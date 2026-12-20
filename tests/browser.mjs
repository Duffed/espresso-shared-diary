import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { once } from 'node:events'
import { chromium, devices } from 'playwright'

const output = await mkdtemp(join(tmpdir(), 'espresso-pwa-'))
const room = { id: '00000000-0000-0000-0000-000000000001', name: 'Testküche', gaggimate: true }
const grinder = {
  id: '00000000-0000-0000-0000-000000000002', brand: 'Eureka', model: 'Mignon',
  minimum: 0, maximum: 15, step: 0.1, archived: false, room_id: room.id,
}
const basket = { id: '00000000-0000-0000-0000-000000000003', name: 'Eigenes Sieb', room_id: room.id }
const baskets = [basket]
const accounts = {
  'alex@example.test': { id: '00000000-0000-0000-0000-000000000004', name: 'Alex' },
  'sam@example.test': { id: '00000000-0000-0000-0000-000000000005', name: 'Sam' },
}
const members = Object.values(accounts).map((account, index) => ({
  room_id: room.id, user_id: account.id, name: account.name, admin: index === 0,
}))
const packages = [], adjustments = []
const beans = [{ id: '00000000-0000-0000-0000-000000000006', room_id: room.id, name: 'Casa Blend', roaster: 'Test Rösterei', archived: false }]
const profiles = []
const photos = new Map()
const shots = []
let lostAcknowledgement = false
let writeAttempts = 0
let rejectDeletion = false
const loadingRequests = []
let failHistoryOffset

function visibleShots() {
  return shots.filter(shot => !shot.deleted_at)
    .sort((a, b) => Date.parse(b.brewed_at) - Date.parse(a.brewed_at) || a.id.localeCompare(b.id))
}

function resultWindow(rows, params) {
  const offset = Number(params.get('offset') ?? 0)
  return rows.slice(offset, params.has('limit') ? offset + Number(params.get('limit')) : undefined)
}

const fold = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

function reply(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}

async function body(request) {
  let data = ''
  for await (const chunk of request) data += chunk
  return JSON.parse(data || '{}')
}

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

function userId(request) {
  const claims = request.headers.authorization?.split('.')[1]
  return claims && JSON.parse(Buffer.from(claims, 'base64url').toString()).sub
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost')
    const path = url.pathname
    if (path === '/auth/v1/authorize') {
      const account = request.headers.cookie?.match(/(?:^|; )test-account=([^;]+)/)?.[1]
      const redirect = new URL(url.searchParams.get('redirect_to'))
      assert.equal(url.searchParams.get('provider'), 'google')
      assert.ok(url.searchParams.get('code_challenge'))
      redirect.searchParams.set('code', decodeURIComponent(account))
      response.writeHead(302, { Location: redirect.href }).end()
      return
    }
    if (path === '/auth/v1/token' && url.searchParams.get('grant_type') === 'pkce') {
      const { auth_code: email, code_verifier } = await body(request)
      assert.ok(code_verifier)
      const account = accounts[email]
      const exp = Math.floor(Date.now() / 1000) + 3600
      const token = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({ sub: account.id, exp }) + '.test'
      return reply(response, {
        access_token: token, refresh_token: 'test', token_type: 'bearer', expires_in: 3600, expires_at: exp,
        user: { id: account.id, email, aud: 'authenticated', role: 'authenticated' },
      })
    }
    if (path.startsWith('/storage/v1/object/')) {
      const key = decodeURIComponent(path.replace('/storage/v1/object/authenticated/', '').replace('/storage/v1/object/', ''))
      if (process.env.LOADING_ONLY && request.method === 'GET') loadingRequests.push({ path, key })
      if (request.method === 'POST') {
        if (process.env.PHOTO_ONLY) {
          const chunks = []
          for await (const chunk of request) chunks.push(chunk)
          const form = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': request.headers['content-type'] } }).formData()
          const file = [...form.values()].find(value => value instanceof Blob)
          photos.set(key, Buffer.from(await file.arrayBuffer()))
        } else {
          for await (const chunk of request) {}
          photos.set(key, await readFile('public/icon-192.png'))
        }
        return reply(response, { Key: key })
      }
      if (request.method === 'DELETE') { const data = await body(request); for (const name of data.prefixes) photos.delete(key + '/' + name); return reply(response, []) }
      const photo = photos.get(key)
      if (!photo) return reply(response, {}, 404)
      const type = process.env.PHOTO_ONLY
        ? ({ webp: 'image/webp', jpg: 'image/jpeg' })[key.split('.').at(-1)] ?? 'image/png'
        : 'image/png'
      response.writeHead(200, { 'Content-Type': type }); response.end(photo); return
    }
    if (path.startsWith('/rest/v1/')) {
      const user = userId(request)
      if (!members.some(member => member.user_id === user)) return reply(response, [], 401)
      const single = request.headers.accept?.includes('object+json')
      const requestLog = { path, method: request.method, query: Object.fromEntries(url.searchParams) }
      if (process.env.LOADING_ONLY) loadingRequests.push(requestLog)
      if (path.endsWith('/rpc/diary_history')) {
        const f = await body(request)
        requestLog.pageLimit = f.page_limit
        requestLog.pageOffset = f.page_offset
        if (failHistoryOffset === f.page_offset) {
          failHistoryOffset = undefined
          return reply(response, { message: 'Testfehler beim Nachladen' }, 400)
        }
        const rows = visibleShots().filter(shot => {
          const bean = beans.find(b => b.id === shot.bean_id)
          const haystack = fold([bean?.name, bean?.roaster, shot.author_name, shot.profile].filter(Boolean).join(' '))
          return (!f.bean_filter || (shot.bean_id || 'none') === f.bean_filter)
            && (!f.author_filter || shot.author_id === f.author_filter)
            && (!f.profile_filter || (shot.profile ? 'profile:' + shot.profile : 'none') === f.profile_filter)
            && (!f.from_time || Date.parse(shot.brewed_at) >= Date.parse(f.from_time))
            && (!f.until_time || Date.parse(shot.brewed_at) < Date.parse(f.until_time))
            && fold(f.search_text).trim().split(/\s+/).every(word => haystack.includes(word))
        })
        return reply(response, rows.slice(f.page_offset, f.page_offset + f.page_limit))
      }
      if (path.endsWith('/rpc/diary_history_options')) {
        const rows = visibleShots()
        return reply(response, {
          beans: [...new Set(rows.map(s => s.bean_id || 'none'))],
          authors: [...new Map(rows.map(s => [s.author_id, s.author_name])).entries()],
          profiles: [...new Set(rows.map(s => s.profile || ''))],
        })
      }
      if (path.endsWith('/rpc/diary_brew_context')) return reply(response, resultWindow(visibleShots(), url.searchParams))
      if (path.endsWith('/rooms')) return reply(response, single ? room : [room])
      if (path.endsWith('/members')) return reply(response, members)
      if (path.endsWith('/grinders')) {
        if (process.env.PHOTO_ONLY && request.method === 'PATCH') {
          Object.assign(grinder, await body(request))
          return reply(response, single ? grinder : [grinder])
        }
        return reply(response, [grinder])
      }
      if (path.endsWith('/profiles')) {
        if (request.method === 'POST') { profiles.push({ ...await body(request), id: crypto.randomUUID(), archived: false, ever_used: false, sort_order: 2147483647 }); return reply(response, null, 201) }
        if (request.method === 'PATCH') { Object.assign(profiles.find(p => p.id === url.searchParams.get('id')?.replace(/^eq\./, '')), await body(request)); return reply(response, null) }
        return reply(response, [...profiles].sort((a, b) => (a.sort_order ?? 2147483647) - (b.sort_order ?? 2147483647) || a.name.localeCompare(b.name)))
      }
      if (path.endsWith('/rpc/create_room_profile')) {
        const { target_room, profile_name, is_flow_based } = await body(request)
        let profile = profiles.find(p => p.room_id === target_room && p.name === profile_name.trim())
        if (profile?.archived) return reply(response, { message: 'Dieses Profil ist archiviert.' }, 400)
        if (!profile) { profile = { id: crypto.randomUUID(), room_id: target_room, name: profile_name.trim(), flow_based: is_flow_based, archived: false, ever_used: false, sort_order: 2147483647 }; profiles.push(profile) }
        return reply(response, single ? profile : [profile])
      }
      if (path.endsWith('/rpc/promote_room_member')) {
        const { target_user } = await body(request)
        if (!members.find(m => m.user_id === user)?.admin) return reply(response, {}, 403)
        members.find(m => m.user_id === target_user).admin = true
        return reply(response, null)
      }
      if (path.endsWith('/rpc/set_profile_order')) {
        const { profile_ids } = await body(request)
        profile_ids.forEach((id, index) => { profiles.find(p => p.id === id).sort_order = index + 1 })
        return reply(response, null)
      }
      if (path.endsWith('/rpc/delete_unused_profile')) {
        const { profile_id } = await body(request)
        const index = profiles.findIndex(p => p.id === profile_id)
        if (profiles[index].ever_used) return reply(response, { message: 'Bereits verwendet' }, 400)
        profiles.splice(index, 1)
        return reply(response, null)
      }
      if (path.endsWith('/bean_packages')) return reply(response, packages)
      if (path.endsWith('/package_adjustments')) return reply(response, adjustments)
      if (path.endsWith('/rpc/create_bean_with_package')) {
        const f = await body(request)
        const bean = { id: f.bean_key, room_id: f.target_room, name: f.bean_name, roaster: f.bean_roaster, photo_path: f.bean_photo, recipe_note: f.bean_recipe_note ?? null, archived: false }
        beans.push(bean)
        packages.push({ id: f.package_key, room_id: f.target_room, bean_id: bean.id, quantity: f.grams, carried_in: 0, transferred_out: 0, opened_at: f.opened, closed_at: null, close_reason: null })
        return reply(response, single ? bean : [bean])
      }
      if (path.endsWith('/rpc/open_bean_package') || path.endsWith('/rpc/open_bean_package_with_history')) {
        const f = await body(request)
        const previous = packages.find(p => p.bean_id === f.target_bean && !p.closed_at)
        if ((previous?.id ?? null) !== f.expected_active) return reply(response, { message: 'Die aktive Packung wurde inzwischen geändert.' }, 400)
        const selected = f.include_existing ? shots.filter(s => s.bean_id === f.target_bean && !s.deleted_at && Date.parse(s.brewed_at) >= Date.parse(f.opened) && Date.parse(s.brewed_at) <= Date.now() && (!s.package_id || s.package_id === previous?.id)) : []
        const moved = selected.filter(s => s.package_id === previous?.id).reduce((n,s) => n+(s.dose ?? 0),0)
        const remaining = previous ? Math.max(0, previous.quantity + previous.carried_in + moved + adjustments.filter(a => a.package_id === previous.id).reduce((n,a) => n+a.amount,0) - shots.filter(s => s.package_id === previous.id && !s.deleted_at).reduce((n,s) => n+(s.dose ?? 0),0)) : 0
        const carry = f.remainder === 'carried' ? remaining : 0
        if (previous) Object.assign(previous, { closed_at: f.opened, close_reason: f.remainder, closed_remaining: remaining, transferred_out: carry })
        const pack = { id: f.new_id, room_id: room.id, bean_id: f.target_bean, quantity: f.grams, carried_in: carry, transferred_out: 0, opened_at: f.opened, closed_at: null, close_reason: null }
        packages.push(pack); selected.forEach(s => { s.package_id = pack.id; s.version++ }); return reply(response, single ? pack : [pack])
      }
      if (path.endsWith('/rpc/edit_bean_package') || path.endsWith('/rpc/edit_bean_package_with_history')) {
        const f = await body(request), p = packages.find(p => p.id === f.target_package)
        Object.assign(p, { quantity: f.grams, opened_at: f.opened });
        if (f.include_existing) shots.filter(s => s.bean_id === p.bean_id && !s.package_id && !s.deleted_at && Date.parse(s.brewed_at) >= Date.parse(p.opened_at) && (!p.closed_at || Date.parse(s.brewed_at) < Date.parse(p.closed_at))).forEach(s => { s.package_id=p.id; s.version++ })
        return reply(response, single ? p : [p])
      }
      if (path.endsWith('/rpc/delete_bean_package')) {
        const f = await body(request), p = packages.find(p => p.id === f.target_package)
        if (!p) return reply(response, null)
        const before = packages.find(q => q.bean_id===p.bean_id && q.closed_at===p.opened_at), after=packages.find(q => q.bean_id===p.bean_id && q.opened_at===p.closed_at)
        if (p.carried_in && before) Object.assign(before,{transferred_out:0,close_reason:'finished'})
        if (p.transferred_out && after) after.carried_in=0
        shots.filter(s=>s.package_id===p.id).forEach(s=>{s.package_id=null;s.version++})
        for(let i=adjustments.length-1;i>=0;i--) if(adjustments[i].package_id===p.id) adjustments.splice(i,1)
        packages.splice(packages.indexOf(p),1);return reply(response,null)
      }
      if (path.endsWith('/rpc/correct_package_stock')) {
        const f = await body(request), p = packages.find(p => p.id === f.target_package)
        const current = p.quantity + p.carried_in + adjustments.filter(a => a.package_id === p.id).reduce((n,a) => n+a.amount,0) - shots.filter(s => s.package_id === p.id && !s.deleted_at).reduce((n,s) => n+(s.dose ?? 0),0)
        adjustments.push({ id: f.correction_id, package_id: p.id, room_id: p.room_id, bean_id: p.bean_id, amount: f.remaining-current, reason: f.note, created_at: new Date().toISOString() }); return reply(response, null)
      }
      if (path.endsWith('/beans')) {
        if (request.method === 'POST') { const bean = { ...await body(request), id: '00000000-0000-0000-0000-000000000007', archived: false }; beans.push(bean); return reply(response, single ? bean : [bean], 201) }
        if (request.method === 'PATCH') { const bean = beans.find(b => b.id === url.searchParams.get('id')?.replace(/^eq\./, '')); Object.assign(bean, await body(request)); return reply(response, single ? bean : [bean]) }
        return reply(response, beans)
      }
      if (path.endsWith('/baskets')) return reply(response, baskets)
      if (path.endsWith('/shots')) {
        if (request.method === 'POST') {
          const shot = await body(request)
          writeAttempts++
          if (shots.some(item => item.id === shot.id)) {
            return reply(response, { code: '23505', message: 'duplicate key' }, 409)
          }
          const member = members.find(member => member.user_id === user)
          shots.push({ ...shot, author_id: user, author_name: member.name, version: 1 })
          if (!lostAcknowledgement) {
            lostAcknowledgement = true
            return reply(response, { message: 'Lost acknowledgement' }, 503)
          }
          const inserted = shots.at(-1)
          return reply(response, single ? inserted : [inserted], 201)
        }
        const id = url.searchParams.get('id')?.replace(/^eq\./, '')
        if (request.method === 'PATCH') {
          const shot = shots.find(item => item.id === id && item.author_id === user && item.version === Number(url.searchParams.get('version')?.replace(/^eq\./, '')))
          const fields = await body(request)
          if (fields.deleted_at && rejectDeletion) return reply(response, { message: 'Test deletion failure' }, 503)
          if (!shot) return reply(response, null)
          Object.assign(shot, fields, { version: shot.version + 1 })
          return reply(response, shot)
        }
        const hash = url.searchParams.get('import_key')?.replace(/^eq\./, '')
        const ids = url.searchParams.get('id')?.match(/^in\.\((.*)\)$/)?.[1].split(',')
        const beanId = url.searchParams.get('bean_id')?.replace(/^eq\./, '')
        const rows = id && !ids ? shots.filter(shot => shot.id === id) : visibleShots()
        const found = resultWindow(rows.filter(shot => (!ids || ids.includes(shot.id)) && (!hash || shot.import_key === hash)
          && (!beanId || shot.bean_id === beanId)), url.searchParams)
        const columns = url.searchParams.get('select')
        const selected = columns && columns !== '*' ? found.map(shot => Object.fromEntries(columns.split(',').map(col => [col, shot[col]]))) : found
        return reply(response, single ? selected[0] ?? null : selected)
      }
      return reply(response, [])
    }
    if (path.startsWith('/realtime/')) return reply(response, {}, 404)
    const file = path === '/' ? 'index.html' : path.slice(1)
    if (file.includes('..') || file.includes('\\')) return reply(response, {}, 400)
    const contentTypes = {
      '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css',
      '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
    }
    const content = await readFile(join(output, file))
    response.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream' })
    response.end(content)
  } catch (error) {
    reply(response, {}, error.code === 'ENOENT' ? 404 : 500)
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
let browser

async function settleHeader(page) {
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    await Promise.allSettled(document.querySelector('.top')?.getAnimations().map(animation => animation.finished) ?? [])
  })
}

async function dragVertical(page, label, distance, horizontal = 0) {
  const slider = page.getByRole('slider', { name: label, exact: true })
  await slider.scrollIntoViewIfNeeded()
  await settleHeader(page)
  // Scrolling may animate the header; wait for the target to stop moving.
  await slider.hover()
  const box = await slider.boundingBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + horizontal, y + distance, { steps: 12 })
  await page.mouse.up()
}
const checkedSettingsGroups = new WeakSet()
async function openPersonalSettings(page) {
  await page.waitForFunction(() => document.querySelector('.room-view') || document.querySelector('.welcome'))
  const groups = page.locator('.settings-personal-group')
  if (!await groups.count()) return
  if (!checkedSettingsGroups.has(page)) {
    assert.equal(await groups.count(), 3)
    assert.equal(await page.locator('.settings-personal-group[open]').count(), 0, 'Personal settings start collapsed')
    await page.screenshot({ path: 'tests/collapsed-settings.png', animations: 'disabled' })
    checkedSettingsGroups.add(page)
  }
  for (const group of await groups.all()) if (!await group.getAttribute('open') && await group.getAttribute('open') !== '') await group.locator(':scope > summary').click()
}
const settingLabel = label => label + (['Dosis', 'Output', 'Laufzeit'].includes(label) ? ' · pro Zug' : ' · pro Umdrehung')

async function login(page, email) {
  await page.context().addCookies([{ name: 'test-account', value: encodeURIComponent(email), url: origin }])
  await page.goto(origin)
  await page.getByRole('button', { name: 'Mit Google anmelden' }).click()
  await page.getByRole('link', { name: 'Testküche', exact: true }).waitFor()
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
}

async function checkQuietHero(page) {
  const hero = page.locator('.brew-hero')
  await hero.waitFor()
  await page.mouse.move(0, 0)
  const snapshot = () => hero.evaluate(async button => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await Promise.all(button.getAnimations({ subtree: true }).map(animation => animation.finished))
    const style = getComputedStyle(button)
    return {
      background: style.backgroundColor,
      image: style.backgroundImage,
      radius: style.borderRadius,
      shadow: style.boxShadow,
      transform: style.transform,
      icon: getComputedStyle(button.querySelector('.hero-cup')).transform,
      plus: getComputedStyle(button.querySelector('b')).transform,
      followsPointer: button.hasAttribute('data-glass-hover'),
    }
  })
  const { background, ...atRest } = await snapshot()
  await hero.hover({ position: { x: 35, y: 35 } })
  const { background: hoverBackground, ...firstHover } = await snapshot()
  assert.deepEqual(firstHover, atRest, 'Hover keeps the hero shape, highlights and icons in place')
  assert.notEqual(hoverBackground, background, 'Hover gives subtle color feedback')
  await hero.hover({ position: { x: 95, y: 35 } })
  assert.deepEqual(await snapshot(), { background: hoverBackground, ...atRest })
}

try {
  const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', output, '--emptyOutDir'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_SUPABASE_URL: origin, VITE_SUPABASE_PUBLISHABLE_KEY: 'test-key' },
  })
  assert.equal(build.status, 0)
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  const startup = await browser.newContext({ colorScheme: 'dark', serviceWorkers: 'block' })
  const startupPage = await startup.newPage()
  await startupPage.route('**/assets/*.js', route => route.abort())
  await startupPage.goto(origin)
  assert.equal(await startupPage.locator('html').getAttribute('data-theme'), 'dark', 'Theme applies even before React loads')
  assert.equal(await startupPage.locator('meta[name="theme-color"]').getAttribute('content'), '#191714')
  assert.equal(await startupPage.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark')
  await startup.close()
  const welcomeContext = await browser.newContext(devices['iPhone 13'])
  const welcomePage = await welcomeContext.newPage()
  await welcomePage.goto(origin)
  await welcomePage.locator('.welcome').waitFor()
  for (const design of ['classic', 'glass']) {
    for (const theme of ['light', 'dark']) {
      await welcomePage.evaluate(({ design, theme }) => {
        document.documentElement.dataset.design = design
        document.documentElement.dataset.theme = theme
      }, { design, theme })
      for (const width of [320, 390]) for (const height of [664, 740, 844]) {
        await welcomePage.setViewportSize({ width, height })
        const layout = await welcomePage.evaluate(() => ({
          height: document.documentElement.scrollHeight,
          width: document.documentElement.scrollWidth,
          visible: innerHeight,
          viewportWidth: innerWidth,
          contentBottom: document.querySelector('.login').getBoundingClientRect().bottom,
        }))
        assert.ok(layout.height <= layout.visible + 1, 'Welcome page fits ' + JSON.stringify({ design, theme, width, height, layout }))
        assert.ok(layout.width <= layout.viewportWidth, 'No horizontal welcome overflow')
      }
      await welcomePage.screenshot({ path: 'tests/welcome-' + design + '-' + theme + '.png', animations: 'disabled' })
    }
  }
  console.log('Welcome page has no extra scroll in classic/glass, light/dark at 320/390 px widths and 664/740/844 px heights.')
  await welcomeContext.close()
  const mobile = await browser.newContext(devices['iPhone 13'])
  const desktop = await browser.newContext()
  await mobile.grantPermissions(['clipboard-read', 'clipboard-write'])
  const first = await mobile.newPage()
  const second = await desktop.newPage()
  if (process.env.REPEAT_ONLY) {
    const source = {
      id: crypto.randomUUID(), room_id: room.id, author_id: accounts['sam@example.test'].id,
      author_name: 'Sam', brewed_at: '2026-01-02T10:00:00Z', version: 1, import_key: 'a'.repeat(64),
      bean_id: beans[0].id, grinder_id: grinder.id, basket_id: basket.id,
      grind: 3.2, dose: 18.5, output: 37.2, duration: 28.7, temperature: 92.5,
      profile: 'Archiviertes Rezept', flow_based: true, max_pressure: 8.5,
      note: 'Süß und rund', grind_advice: 'exact', grind_target: 3.4, rating: 4,
    }
    shots.push(source)
    await login(first, 'alex@example.test')
    await first.bringToFront()
    const card = first.locator('.swipe-entry[data-enabled] > .swipe-entry-content > .history-entry').first()
    await card.waitFor()
    assert.equal(await first.locator('.swipe-delete-hint').count(), 0)
    const touch = await mobile.newCDPSession(first)
    async function swipeShot(dx, dy = 0, end = 'touchEnd') {
      const copy = card.locator('.entry-copy')
      await copy.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await settleHeader(first)
      const box = await copy.boundingBox()
      const x = box.x + 12, y = box.y + box.height / 2
      const target = await first.evaluate(({ x, y }) => {
        const element = document.elementFromPoint(x, y)
        return element?.closest('.history-entry') ? 'card' : element?.outerHTML.slice(0, 100)
      }, { x, y })
      assert.equal(target, 'card', JSON.stringify({ x, y, box }))
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let step = 1; step <= 8; step++)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * step / 8, y: y + dy * step / 8 }] })
      await touch.send('Input.dispatchTouchEvent', { type: end, touchPoints: [] })
    }
    await swipeShot(45)
    await swipeShot(30, 95)
    await swipeShot(115, 0, 'touchCancel')
    assert.equal(await first.locator('.shot-form, .shot-dialog').count(), 0)
    await swipeShot(115)
    const result = first.getByRole('heading', { name: 'Ergebnis – 5/5' })
    await result.waitFor({ timeout: 5000 }).catch(async error => {
      throw new Error(await first.locator('.room-content').innerText(), { cause: error })
    })
    assert.equal(shots.length, 1, 'Repeating opens a draft without saving')
    assert.equal(await first.getByRole('slider', { name: 'Output', exact: true }).getAttribute('aria-valuenow'), '37.2')
    assert.equal(await first.getByRole('slider', { name: 'Laufzeit', exact: true }).getAttribute('aria-valuenow'), '28.7')
    assert.equal(await first.getByRole('textbox', { name: 'Notiz', exact: true }).inputValue(), '')
    assert.equal(await first.getByRole('group', { name: 'Kaffee bewerten' }).locator('button[aria-pressed="true"]').count(), 0)
    await first.reload()
    await result.waitFor()
    await first.getByRole('button', { name: 'Zurück', exact: true }).click()
    assert.equal(await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3.2')
    await first.getByRole('button', { name: 'Zurück', exact: true }).click()
    assert.equal(await first.getByRole('button', { name: source.profile, exact: false }).getAttribute('aria-pressed'), 'true')
    await first.getByRole('button', { name: 'Weiter →', exact: true }).click()
    await first.getByRole('button', { name: 'Weiter →', exact: true }).click()
    await first.getByRole('button', { name: 'Bezug speichern', exact: true }).click()
    await first.locator('.history-entry').filter({ hasText: 'Alex' }).waitFor()
    assert.equal(shots.length, 2)
    const { id, author_id, author_name, brewed_at, import_key, version, note, rating, max_pressure, ...fields } = source
    const saved = shots.find(shot => shot.id !== id)
    assert.equal(saved.author_id, accounts['alex@example.test'].id)
    assert.equal(saved.import_key, null)
    assert.equal(saved.note, null)
    assert.equal(saved.rating, null)
    assert.equal(saved.pressure_text, '8,5 bar')
    assert.ok(Date.parse(saved.brewed_at) > Date.parse(brewed_at))
    for (const [field, value] of Object.entries(fields)) assert.deepEqual(saved[field], value, field)
    assert.equal(source.version, version)
    assert.equal(source.note, note)
    assert.equal(source.rating, rating)

    await login(second, 'alex@example.test')
    await second.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Verlauf', exact: true }).click()
    await second.locator('.history-entry').first().press('ArrowRight')
    await second.getByRole('heading', { name: 'Ergebnis – 5/5' }).waitFor()
    await second.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click()
    await second.getByRole('heading', { name: 'Verlauf', exact: true }).waitFor()
    assert.equal(shots.length, 2)
    console.log('Right swipe and keyboard repeat preserve recipe fields, reset feedback, and create a new shot.')
  } else if (process.env.PHOTO_ONLY) {
    await login(first, 'alex@example.test')
    await first.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Bohnen', exact: true }).click()
    await first.getByRole('button', { name: '＋ Bohne', exact: true }).click()
    await first.getByLabel('Kaffeesorte').fill('Bohne mit großem Foto')
    const sourceSize = await first.getByLabel('Bohnenfoto', { exact: true }).evaluate(async input => {
      const canvas = document.createElement('canvas')
      canvas.width = 3000
      canvas.height = 2000
      const context = canvas.getContext('2d')
      const pixels = context.createImageData(canvas.width, canvas.height)
      let random = 1
      for (let index = 0; index < pixels.data.length; index += 4) {
        random ^= random << 13
        random ^= random >>> 17
        random ^= random << 5
        pixels.data[index] = random & 255
        pixels.data[index + 1] = (random >>> 8) & 255
        pixels.data[index + 2] = (random >>> 16) & 255
        pixels.data[index + 3] = index < canvas.width * 4 * 120 ? 0 : 255
      }
      context.putImageData(pixels, 0, 0)
      const original = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      const files = new DataTransfer()
      files.items.add(new File([original], 'gross.png', { type: 'image/png' }))
      input.files = files.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return original.size
    })
    assert.ok(sourceSize > 5 * 1024 * 1024, 'Fixture exceeds the old selection limit')
    const preview = first.locator('.photo-picker img')
    await preview.waitFor({ timeout: 5000 })
    await preview.evaluate(img => img.decode())
    assert.equal(await preview.evaluate(img => Math.max(img.naturalWidth, img.naturalHeight)), 640)
    await first.getByRole('button', { name: 'Bohne speichern', exact: true }).click()
    const card = first.locator('.bean-card').filter({ hasText: 'Bohne mit großem Foto' })
    const image = card.locator('img')
    await image.waitFor()
    const path = beans.find(bean => bean.name === 'Bohne mit großem Foto').photo_path
    const uploadSize = photos.get('bean-photos/' + path).length
    assert.ok(uploadSize < sourceSize / 10, 'The storage upload contains the compressed image')

    const nav = first.getByRole('navigation', { name: 'Hauptnavigation' })
    await nav.getByRole('button', { name: 'Einstellungen', exact: true }).click()
    const grinderGroup = first.locator('.settings-group').filter({ has: first.locator('summary strong').filter({ hasText: /^Mühlen$/ }) })
    await grinderGroup.locator('summary').click()
    await grinderGroup.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
    const equipmentForm = grinderGroup.locator('form')
    const pastedSize = await equipmentForm.evaluate(async form => {
      const canvas = document.createElement('canvas')
      canvas.width = 1800
      canvas.height = 900
      const context = canvas.getContext('2d')
      const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height)
      gradient.addColorStop(0, '#cea966')
      gradient.addColorStop(1, '#432019')
      context.fillStyle = gradient
      context.fillRect(0, 0, canvas.width, canvas.height)
      const original = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.96))
      const files = new DataTransfer()
      files.items.add(new File([original], 'muehle.jpg', { type: 'image/jpeg' }))
      form.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: files }))
      return original.size
    })
    const grinderPreview = equipmentForm.locator('.photo-picker img')
    await grinderPreview.waitFor()
    assert.equal(await grinderPreview.evaluate(async img => { await img.decode(); return img.naturalWidth }), 640)
    await equipmentForm.getByRole('button', { name: 'Speichern', exact: true }).click()
    await equipmentForm.waitFor({ state: 'hidden' })
    assert.ok(grinder.photo_path.endsWith('.jpg'))
    assert.ok(photos.get('equipment/' + grinder.photo_path).length < pastedSize)

    await nav.getByRole('button', { name: 'Bohnen', exact: true }).click()
    await image.waitFor()
    await mobile.setOffline(true)
    await first.reload()
    await image.waitFor()
    assert.deepEqual(await image.evaluate(async img => {
      await img.decode()
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')
      context.drawImage(img, 0, 0)
      return [img.naturalWidth, img.naturalHeight, context.getImageData(0, 0, 1, 1).data[3]]
    }), [640, 427, 0], 'The offline image retains its reduced dimensions and transparency')
    console.log(JSON.stringify({ photoUpload: { sourceBytes: sourceSize, uploadedBytes: uploadSize, dimensions: '3000x2000 -> 640x427', offline: true } }))
  } else if (process.env.LOADING_ONLY) {
    grinder.photo_path = room.id + '/grinder.png'
    beans[0].photo_path = room.id + '/bean.png'
    basket.photo_path = room.id + '/basket.png'
    baskets.push({ ...basket, id: crypto.randomUUID(), name: 'Zweites Testsieb', photo_path: null })
    const testPhoto = await readFile('public/icon-192.png')
    photos.set('equipment/' + grinder.photo_path, testPhoto)
    photos.set('equipment/' + basket.photo_path, testPhoto)
    photos.set('bean-photos/' + beans[0].photo_path, testPhoto)
    const [today, yesterday, tomorrow] = await first.evaluate(() => {
      const now = new Date()
      return [0, -1, 1].map(offset => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime())
    })
    const brewTimes = Array.from({ length: 43 }, (_, i) => yesterday - 1 - (42 - i) * 86400000)
    brewTimes.push(today - 1, today, today + 1000, today + 2000)
    const makeShot = (index, profile) => ({
      id: crypto.randomUUID(), room_id: room.id, bean_id: beans[0].id, author_id: accounts['alex@example.test'].id,
      author_name: 'Alex', brewed_at: new Date(brewTimes[index]).toISOString(),
      dose: 18, output: 36, duration: 26, profile, version: 1,
    })
    for (let i = 0; i < 45; i++) shots.push(makeShot(i, i === 0 ? 'Älteres Einzelprofil' : 'Standard'))
    await login(first, 'alex@example.test')
    await first.waitForFunction(() => document.querySelectorAll('.history-entry').length === 10)
    const startup = loadingRequests.filter(call => call.path.endsWith('/shots'))
    assert.equal(startup.length, 1)
    assert.equal(startup[0].query.limit, '10')
    assert.ok(!loadingRequests.some(call => call.path.includes('bean_packages') || call.path.includes('diary_brew_context')))
    assert.ok(!loadingRequests.some(call => /\/(grinders|baskets|profiles)$/.test(call.path) || call.key?.startsWith('equipment/')),
      'The first home cards do not require profiles or equipment')
    await first.locator('.history-entry .photo img').first().waitFor()
    assert.equal(loadingRequests.filter(call => call.key?.startsWith('bean-photos/')).length, 1)
    const homeOrder = await first.locator('.home-screen .section-heading h2, .chronicle .section-heading h2, .chronicle .history-entry time')
      .evaluateAll(entries => entries.map(entry => entry.getAttribute('datetime') ?? entry.textContent))
    const newest = visibleShots().slice(0, 10).map(shot => shot.brewed_at)
    assert.deepEqual(homeOrder, ['Heute', newest[0], 'Gestern', newest[1], 'Letzte Bezüge', ...newest.slice(2)])

    loadingRequests.length = 0
    shots.push(makeShot(45, 'Neu synchronisiert'))
    await first.bringToFront()
    await first.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await first.locator('.history-entry').filter({ hasText: 'Neu synchronisiert' }).waitFor({ timeout: 5000 }).catch(async error => {
      throw new Error(JSON.stringify({ requests: loadingRequests, status: await first.locator('[role="alert"]').allTextContents() }), { cause: error })
    })
    const delta = loadingRequests.filter(call => call.path.endsWith('/shots'))
    assert.equal(delta.length, 2)
    assert.equal(delta[0].query.select, 'id,version')
    assert.equal(delta[1].query.id, 'in.(' + shots.at(-1).id + ')')
    assert.ok(!loadingRequests.some(call => call.path.endsWith('/beans')))
    assert.equal(await first.locator('.history-entry').count(), 10)

    await first.locator('.history-entry').first().locator('.rating-star svg').first().tap({ timeout: 5000 })
    await first.getByRole('dialog').waitFor({ timeout: 3000 })
    await first.getByRole('button', { name: 'Übersicht schließen' }).click()
    await first.getByRole('dialog').waitFor({ state: 'hidden' })

    const openHistory = page => page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Verlauf', exact: true }).click()
    const waitForCards = (page, count) => page.waitForFunction(n => document.querySelectorAll('.history-entry').length === n, count)
    const loadMore = first.getByRole('button', { name: 'Mehr laden', exact: true })
    const historyCalls = () => loadingRequests.filter(call => call.path.endsWith('/diary_history'))
    const offsets = () => historyCalls().map(call => call.pageOffset)
    const dates = () => first.locator('.history-entry time').evaluateAll(nodes => nodes.map(node => node.dateTime))
    await openHistory(first)
    await waitForCards(first, 20)
    assert.deepEqual(offsets(), [0])
    const initialDates = await dates()
    await loadMore.scrollIntoViewIfNeeded()
    await waitForCards(first, 40)
    assert.deepEqual(offsets(), [0, 20])
    assert.deepEqual((await dates()).slice(0, 20), initialDates)
    await first.getByRole('searchbox').fill('alteres einzelprofil')
    await first.locator('.history-entry').filter({ hasText: 'Älteres Einzelprofil' }).waitFor()
    await waitForCards(first, 1)
    assert.equal(await loadMore.count(), 0)
    await first.getByRole('searchbox').fill('')
    await waitForCards(first, 20)

    failHistoryOffset = 20
    await loadMore.scrollIntoViewIfNeeded()
    const retry = first.getByRole('button', { name: 'Erneut versuchen', exact: true })
    await retry.waitFor()
    await waitForCards(first, 20)
    await retry.click()
    await waitForCards(first, 40)

    // Simulate an insert that shifted the offsets before its realtime event arrived.
    const beforeInsert = offsets().length
    shots.push(makeShot(46, 'Beim Scrollen hinzugefügt'))
    await loadMore.scrollIntoViewIfNeeded()
    await waitForCards(first, 47)
    assert.deepEqual(offsets().slice(beforeInsert), [40, 0, 20, 40])
    assert.deepEqual(await dates(), visibleShots().map(shot => shot.brewed_at))
    assert.equal(await loadMore.count(), 0)
    assert.ok(historyCalls().every(call => call.pageLimit === 21))
    await first.locator('.history-card-block').last().scrollIntoViewIfNeeded()
    await first.waitForFunction(() => !document.querySelector('.history-card-block')
      .firstElementChild.checkVisibility({ contentVisibilityAuto: true }))

    await desktop.addInitScript(() => Object.defineProperty(window, 'IntersectionObserver', { value: undefined }))
    await login(second, 'alex@example.test')
    for (const design of ['classic', 'glass']) {
      await second.evaluate(value => { document.documentElement.dataset.design = value }, design)
      await checkQuietHero(second)
    }
    await openHistory(second)
    await waitForCards(second, 20)
    await second.locator('.history-entry').first().locator('.rating-star svg').last().click()
    await second.getByRole('dialog').waitFor({ timeout: 3000 })
    await second.keyboard.press('Escape')
    await second.getByRole('dialog').waitFor({ state: 'hidden' })
    const manual = second.getByRole('button', { name: 'Mehr laden', exact: true })
    await manual.scrollIntoViewIfNeeded()
    await waitForCards(second, 20)
    await manual.click()
    await waitForCards(second, 40)

    const mobileNav = first.getByRole('navigation', { name: 'Hauptnavigation' })
    const photoLoads = path => loadingRequests.filter(call => call.key === path).length
    await mobileNav.getByRole('button', { name: 'Start', exact: true }).click()
    await first.getByRole('heading', { name: 'Heute', exact: true }).waitFor()
    await first.locator('.brew-hero').click()
    await first.locator('.shot-form').waitFor()
    assert.ok(loadingRequests.some(call => call.path.endsWith('/profiles')), 'The brew flow loads profiles when needed')
    assert.equal(photoLoads('equipment/' + basket.photo_path), 0)
    await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
    const basketCard = first.locator('.basket-picker .bean-picture-card').filter({ hasText: 'Eigenes Sieb' })
    const basketPhoto = basketCard.locator('.photo img')
    await basketCard.scrollIntoViewIfNeeded()
    await basketPhoto.waitFor()
    assert.equal(photoLoads('equipment/' + basket.photo_path), 1)

    const remotePhotoUrl = origin.replace('127.0.0.1', 'localhost') + '/icon-192.png'
    const showRemotePhoto = () => first.evaluate(async url => {
      const img = new Image()
      img.src = url
      await img.decode()
    }, remotePhotoUrl)
    await showRemotePhoto()
    await first.waitForFunction(url => caches.match(url).then(Boolean), remotePhotoUrl)
    await mobile.setOffline(true)
    await first.reload()
    await basketCard.scrollIntoViewIfNeeded()
    await basketPhoto.waitFor()
    await showRemotePhoto()
    assert.equal(photoLoads('equipment/' + basket.photo_path), 1, 'A saved equipment photo is available after an offline reload')
    await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click()
    await first.locator('.history-entry .photo img').first().waitFor()
    await first.clock.setFixedTime(new Date(tomorrow))
    await first.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await first.locator('.home-screen').getByRole('heading', { name: 'Gestern', exact: true }).waitFor()
    await waitForCards(first, 10)
    console.log('Minimal home requests, on-demand profiles and equipment, offline image caches, date groups, history loading, star clicks and steady hero hover passed.')

    const olderBean = { ...beans[0], id: crypto.randomUUID(), name: 'Ältere Bohne' }
    beans.push(olderBean)
    for (let i = 0; i < 6; i++) shots.push({
      ...makeShot(i, 'Profil A'), bean_id: olderBean.id, basket_id: basket.id, grinder_id: grinder.id,
      brewed_at: new Date(brewTimes[i] - 365 * 86400000).toISOString(), dose: 15 + i, output: 30 + i, grind: 3 + i,
    })
    await first.clock.setFixedTime(new Date())
    await mobile.setOffline(false)
    const beanDialog = first.locator('.bean-shot-dialog')
    const shotDialog = first.locator('.shot-dialog:not(.bean-shot-dialog)')
    await first.locator('.history-entry .entry-bean-preview').first().click()
    await beanDialog.locator('.bean-shot-row').nth(4).waitFor()
    assert.equal(await shotDialog.count(), 0, 'The package image opens the bean overview')
    await beanDialog.locator('.bean-shot-row').first().click()
    await shotDialog.locator('.shot-dialog-values').waitFor()
    await first.keyboard.press('Escape')
    await shotDialog.waitFor({ state: 'hidden' })
    assert.equal(await beanDialog.isVisible(), true, 'Closing a shot returns to the bean overview')
    await first.keyboard.press('Escape')
    await beanDialog.waitFor({ state: 'hidden' })
    await first.locator('.history-entry .entry-copy').first().click()
    await shotDialog.waitFor()
    await first.keyboard.press('Escape')
    await shotDialog.waitFor({ state: 'hidden' })

    await mobileNav.getByRole('button', { name: 'Bohnen', exact: true }).click()
    await first.getByRole('button', { name: 'Letzte Bezüge für Ältere Bohne', exact: true }).click()
    await beanDialog.getByText('20 g → 35 g', { exact: true }).waitFor()
    assert.equal(await beanDialog.locator('.bean-shot-row').count(), 5)
    assert.match(await beanDialog.locator('.bean-shot-row').first().innerText(), /Eigenes Sieb.*Profil A.*Mahlgrad 8/s)
    assert.ok(loadingRequests.some(call => call.query?.bean_id === 'eq.' + olderBean.id && call.query.limit === '5'))
    await beanDialog.getByRole('button', { name: 'Alle Bezüge', exact: true }).click()
    await waitForCards(first, 6)
    const beanFilter = first.locator('.history-bean-filter')
    await beanFilter.getByLabel('Bohne: Ältere Bohne', { exact: true }).click()
    const cafeOption = beanFilter.getByRole('button', { name: 'Casa Blend', exact: true })
    await cafeOption.locator('img').waitFor()
    await cafeOption.click()
    await first.locator('.history-entry').first().getByRole('heading', { name: 'Casa Blend', exact: true }).waitFor()

    await first.locator('.quick-brew').click()
    await first.locator('.shot-form').getByRole('button', { name: /Ältere Bohne/ }).click()
    await first.locator('.wizard-actions').getByRole('button', { name: 'Letzte Bezüge', exact: true }).click()
    await beanDialog.getByText('20 g → 35 g', { exact: true }).waitFor()
    await first.keyboard.press('Escape')
    await beanDialog.waitFor({ state: 'hidden' })
    assert.equal(await first.locator('.shot-form').getByRole('button', { name: /Ältere Bohne/ }).getAttribute('aria-pressed'), 'true')
    await first.locator('.wizard-actions').getByRole('button', { name: 'Weiter →', exact: true }).click()
    await first.locator('.basket-picker').getByRole('button', { name: /Eigenes Sieb/ }).click()
    assert.equal(await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuenow'), '20')
    console.log('Bean previews open from home images, the library and the wizard, and history filters show bean photos.')

    await first.getByRole('button', { name: 'Schritt 1: Bohne', exact: true }).click()
    await first.locator('.wizard-actions').getByRole('button', { name: 'Letzte Bezüge', exact: true }).click()
    const repeatRow = beanDialog.locator('.bean-shot-row').filter({ hasText: '20 g → 35 g' })
    await repeatRow.scrollIntoViewIfNeeded()
    await repeatRow.hover()
    const touch = await mobile.newCDPSession(first)
    const swipeBeanShot = async distance => {
      const box = await repeatRow.boundingBox()
      const x = box.x + 15, y = box.y + box.height / 2
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let step = 1; step <= 8; step++) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + distance * step / 8, y }] })
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    const shotCountBeforeRepeat = shots.length
    await swipeBeanShot(45)
    assert.ok(await repeatRow.isVisible(), 'A short swipe leaves the overview open')
    assert.equal(await shotDialog.count(), 0, 'Swiping does not open shot details')
    await swipeBeanShot(115)
    await first.getByRole('heading', { name: 'Ergebnis – 5/5', exact: true }).waitFor()
    await beanDialog.waitFor({ state: 'hidden' })
    assert.equal(await first.getByRole('slider', { name: 'Output', exact: true }).getAttribute('aria-valuenow'), '35')
    assert.equal(shots.length, shotCountBeforeRepeat, 'Repeating starts a draft without saving')
    await first.getByRole('button', { name: 'Schritt 4: Mahlgrad', exact: true }).click()
    assert.equal(await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '8')
    await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click()
    await first.getByRole('heading', { name: 'Bohne – 1/5', exact: true }).waitFor()
    assert.equal(await first.locator('.shot-form').getByRole('button', { name: /Ältere Bohne/ }).getAttribute('aria-pressed'), 'true')
    console.log('A right swipe in the bean overview repeats the shot and cancelling restores the original draft.')
  } else {
  await Promise.all([login(first, 'alex@example.test'), login(second, 'sam@example.test')])
  const navigationContext = await browser.newContext(devices['iPhone 13'])
  const navigationPage = await navigationContext.newPage()
  await login(navigationPage, 'alex@example.test')
  await navigationPage.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Einstellungen', exact: true }).click()
  await openPersonalSettings(navigationPage)
  for (const name of ['Klassisch', 'Glas']) assert.equal(await navigationPage.getByRole('button', { name, exact: true }).count(), 1)
  for (const [name, design] of [['Klassisch', 'classic'], ['Glas', 'glass']]) {
    await navigationPage.getByRole('button', { name, exact: true }).click()
    assert.equal(await navigationPage.locator('html').getAttribute('data-design'), design)
    await navigationPage.locator('#root').evaluate(el => { el.scrollTop = 0 })
    await navigationPage.waitForFunction(() => document.querySelector('.top').getAttribute('data-scroll-hidden') === 'false')
    {
      const nav = await navigationPage.locator('.bottom-nav').boundingBox()
      const content = await navigationPage.locator('.workspace').boundingBox()
      assert.ok(Math.abs(nav.x - content.x) < 1 && Math.abs(nav.width - content.width) < 1, `${design}: navigation matches content width`)
      assert.match(await navigationPage.locator('.bottom-nav').evaluate(el => getComputedStyle(el).backdropFilter), /blur\(16px\)/)
    }
    await navigationPage.screenshot({ path: `tests/merged-mobile-${design}.png`, animations: 'disabled' })
  }
  await navigationPage.getByRole('button', { name: 'Klassisch', exact: true }).click()
  await navigationPage.locator('#root').evaluate(el => { el.scrollTop = 0 })
  await navigationPage.waitForFunction(() => Math.abs(document.querySelector('.top').getBoundingClientRect().top) < 1)
  const headerHeight = await navigationPage.locator('.top').evaluate(el => el.offsetHeight)
  const motion = await navigationPage.evaluate(() => new Promise(resolve => {
    const root = document.querySelector('#root'), content = document.querySelector('.workspace')
    const start = performance.now(), before = content.getBoundingClientRect().top + root.scrollTop, frames = []
    root.scrollTop = 160
    function sample() {
      frames.push(content.getBoundingClientRect().top + root.scrollTop)
      if (performance.now() - start < 700) requestAnimationFrame(sample)
      else resolve({ before, frames, scroll: root.scrollTop })
    }
    requestAnimationFrame(sample)
  }))
  assert.ok(Math.abs(motion.before - motion.frames.at(-1) - headerHeight) < 1, 'Hidden header releases its full space')
  assert.ok(motion.frames.filter(y => y < motion.before - 1 && y > motion.frames.at(-1) + 1).length >= 4, 'Content moves through intermediate positions')
  assert.equal(motion.scroll, 160, 'Animation does not alter the user scroll position')
  await navigationPage.locator('#root').evaluate(el => { el.scrollTop -= 12 })
  await navigationPage.waitForFunction(() => document.querySelector('.top').getAttribute('data-scroll-hidden') === 'false')
  await navigationContext.close()
  console.log('Merged navigation: both designs retained, mobile widths/blur and smooth root-scroll header passed.')
  const recipeContext = await browser.newContext(devices['iPhone 13'])
  const recipePage = await recipeContext.newPage()
  const originalBeanCount = beans.length
  const originalPackCount = packages.length
  await login(recipePage, 'alex@example.test')
  await recipePage.getByRole('button', { name: 'Bohnen', exact: true }).click()
  await recipePage.getByRole('button', { name: '＋ Bohne', exact: true }).click()
  await recipePage.getByLabel('Kaffeesorte', { exact: true }).fill('Rezeptbohne')
  const beanRecipe = recipePage.getByLabel('Rezeptempfehlung · optional', { exact: true })
  await beanRecipe.fill('18 g ein\n40 g aus')
  await recipePage.getByLabel('Erste Packung erfassen', { exact: true }).check()
  await recipePage.getByRole('button', { name: 'Bohne speichern', exact: true }).click()
  const recipeBean = recipePage.locator('.bean-card').filter({ hasText: 'Rezeptbohne' })
  await recipeBean.getByText('Noch ca. 250 g', { exact: true }).waitFor()
  await recipeBean.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
  assert.equal(await beanRecipe.inputValue(), '18 g ein\n40 g aus')
  const updatedRecipe = '18 g ein\n42 g aus in 28 s'
  await beanRecipe.fill(updatedRecipe)
  await recipePage.getByRole('button', { name: 'Bohne speichern', exact: true }).click()
  await beanRecipe.waitFor({ state: 'hidden' })
  await recipePage.locator('.quick-brew').click()
  await recipePage.locator('.shot-form').waitFor()
  const preview = recipePage.locator('.wizard-actions > .bean-recipe-note > p')
  await preview.waitFor({ state: 'hidden' })
  await recipePage.getByRole('button', { name: /Rezeptbohne/ }).click()
  await preview.waitFor()
  assert.equal(await preview.textContent(), updatedRecipe)
  for (const width of [390, 1280]) {
    await recipePage.setViewportSize({ width, height: 844 })
    const previewBox = await preview.boundingBox()
    const nextBox = await recipePage.locator('.wizard-actions .primary').boundingBox()
    assert.ok(previewBox.y + previewBox.height <= nextBox.y, 'Recipe is above the wizard buttons')
  }
  await recipePage.locator('.bean-picture-card').filter({ hasText: beans[0].name }).first().click()
  await preview.waitFor({ state: 'hidden' })
  await recipeContext.close()
  beans.splice(originalBeanCount)
  packages.splice(originalPackCount)
  console.log('Bean recipe note saves, can be edited and follows the selected bean above the wizard buttons.')

  const combinationContext = await browser.newContext(devices['iPhone 13'])
  const combinationPage = await combinationContext.newPage()
  const otherBean = { ...beans[0], id: crypto.randomUUID(), name: 'Zweite Bohne' }
  const otherBasket = { ...basket, id: crypto.randomUUID(), name: 'Zweites Sieb' }
  beans.push(otherBean)
  baskets.push(otherBasket)
  profiles.push(...['Profil A', 'Profil B'].map(name => ({ id: crypto.randomUUID(), room_id: room.id, name })))
  const combinationShots = [
    { bean_id: beans[0].id, basket_id: basket.id, dose: 18, profile: 'Profil A', grind: 8 },
    { bean_id: beans[0].id, basket_id: basket.id, dose: 19, profile: 'Profil A', grind: 10 },
    { bean_id: beans[0].id, basket_id: basket.id, dose: 19, profile: 'Profil B', grind: 12 },
    { bean_id: beans[0].id, basket_id: otherBasket.id, dose: 20, profile: 'Profil A', grind: 13 },
    { bean_id: otherBean.id, basket_id: basket.id, dose: 18, profile: 'Profil A', grind: 7 },
  ]
  const shotCountBeforeCombinations = shots.length
  for (const [index, fields] of combinationShots.entries()) {
    shots.push({
      ...fields, id: crypto.randomUUID(), room_id: room.id, version: 1, grinder_id: grinder.id,
      brewed_at: new Date(2026, 0, index + 1).toISOString(),
      author_id: accounts['sam@example.test'].id, author_name: 'Sam',
    })
  }
  await login(combinationPage, 'alex@example.test')
  await combinationPage.locator('.quick-brew').click()
  await combinationPage.getByRole('button', { name: /Casa Blend/ }).click()
  const next = combinationPage.getByRole('button', { name: 'Weiter →', exact: true })
  const doseStep = combinationPage.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true })
  const profileStep = combinationPage.getByRole('button', { name: 'Schritt 3: Profil', exact: true })
  const doseSlider = combinationPage.getByRole('slider', { name: 'Dosis', exact: true })
  const grindSlider = combinationPage.getByRole('slider', { name: 'Mahlgrad', exact: true })
  const chooseProfile = async name => {
    await combinationPage.locator('.profile-options').getByRole('button', { name: new RegExp(name) }).click()
    await next.click()
  }
  await next.click()
  assert.equal(await doseSlider.getAttribute('aria-valuenow'), '19')
  await next.click()
  await chooseProfile('Profil A')
  assert.equal(await grindSlider.getAttribute('aria-valuenow'), '10')
  await profileStep.click()
  await chooseProfile('Profil B')
  assert.equal(await grindSlider.getAttribute('aria-valuenow'), '12')
  await doseStep.click()
  await combinationPage.getByRole('button', { name: 'Dosis verringern', exact: true }).click({ clickCount: 2 })
  await next.click()
  await chooseProfile('Profil A')
  assert.equal(await grindSlider.getAttribute('aria-valuenow'), '8')
  await doseStep.click()
  await combinationPage.getByRole('button', { name: /Zweites Sieb/ }).click()
  assert.equal(await doseSlider.getAttribute('aria-valuenow'), '20')
  await next.click()
  await next.click()
  assert.equal(await grindSlider.getAttribute('aria-valuenow'), '13')
  await combinationPage.getByRole('button', { name: 'Schritt 1: Bohne', exact: true }).click()
  await combinationPage.getByRole('button', { name: /Zweite Bohne/ }).click()
  await next.click()
  await combinationPage.getByRole('button', { name: /Eigenes Sieb/ }).click()
  assert.equal(await doseSlider.getAttribute('aria-valuenow'), '18')
  await next.click()
  await next.click()
  assert.equal(await grindSlider.getAttribute('aria-valuenow'), '7')
  await combinationContext.close()
  shots.splice(shotCountBeforeCombinations)
  profiles.splice(-2)
  beans.pop()
  baskets.pop()
  console.log('Bean and basket restore dose, while profile, dose and basket changes restore the original grind for each recipe.')
  // Existing navigation scenarios exercise the opt-in fast flow.
  await first.evaluate(user => localStorage.setItem('espresso-diary-quick-navigation:' + user, 'true'), accounts['alex@example.test'].id)
  await second.evaluate(user => localStorage.setItem('espresso-diary-quick-navigation:' + user, 'true'), accounts['sam@example.test'].id)

  if (!process.env.FEEDBACK_ONLY) {
  assert.equal(await first.locator('header .app-brand').textContent(), room.name)
  assert.equal(await first.locator('.page-title').count(), 0)
  await first.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Bohnen', exact: true }).click()
  await first.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Verlauf', exact: true }).click()
  await first.goBack()
  await first.getByRole('heading', { name: 'Bohnen', exact: true }).waitFor()
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('heading', { name: 'Bohnen', exact: true }).waitFor()
  await first.goBack()
  await first.locator('.brew-hero').waitFor()
  await first.goForward()
  await first.getByRole('heading', { name: 'Bohnen', exact: true }).waitFor()
  await first.goBack()
  await first.locator('.brew-hero').waitFor()
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  assert.equal(await first.locator('.step-track button').count(), 5)
  assert.equal(await first.getByRole('button', { name: /Schritt .*: Profil/ }).count(), 1)
  await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
  assert.equal(await first.locator('.basket-picker').count(), 0, 'Single basket selection is hidden')
  await first.evaluate(user => localStorage.setItem('espresso-diary-quick-navigation:' + user, 'false'), accounts['alex@example.test'].id)
  const presetPanel = first.getByRole('complementary', { name: 'Kaffeemengen-Presets' })
  for (const amount of [7,14,19,25]) assert.equal(await presetPanel.getByRole('button', { name: amount + ' g', exact: true }).count(), 1)
  await presetPanel.getByRole('button', { name: '14 g', exact: true }).click()
  assert.equal(await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuenow'), '14')
  assert.equal(await presetPanel.getByRole('button', { name: '+ / Bearbeiten', exact: true }).count(), 0)
  await first.getByRole('button', { name: 'Wert direkt eingeben', exact: true }).click()
  await first.getByLabel('Dosis direkt', { exact: true }).fill('18')
  await first.getByRole('button', { name: 'Wert direkt eingeben', exact: true }).click()
  await first.evaluate(user => localStorage.setItem('espresso-diary-quick-navigation:' + user, 'true'), accounts['alex@example.test'].id)
  await presetPanel.getByRole('button', { name: '19 g', exact: true }).click()
  await first.getByRole('heading', { name: 'Profil – 3/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
  assert.equal(await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuenow'), '19')
  await first.evaluate(user => localStorage.setItem('espresso-diary-quick-navigation:' + user, 'false'), accounts['alex@example.test'].id)
  await presetPanel.getByRole('button', { name: '14 g', exact: true }).click()
  assert.equal(await first.locator('.shot-form').getAttribute('data-step'), '2')
  await first.locator('.dose-value').tap({ force: true })
  await first.getByRole('heading', { name: 'Profil – 3/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
  await first.getByRole('button', { name: 'Wert direkt eingeben', exact: true }).click()
  await first.getByLabel('Dosis direkt', { exact: true }).fill('18')
  await first.getByRole('button', { name: 'Wert direkt eingeben', exact: true }).click()
  await first.evaluate(user => localStorage.setItem('espresso-diary-quick-navigation:' + user, 'true'), accounts['alex@example.test'].id)
  assert.equal(await first.locator('.dose-control .roller-hint').count(), 0)
  await first.screenshot({ path: 'tests/dose-presets.png', animations: 'disabled' })

  assert.equal(await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuemin'), '7')
  assert.equal(await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuemax'), '25')
  await first.getByRole('button', { name: 'Weiter →', exact: true }).click()
  await first.getByRole('heading', { name: 'Profil – 3/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Weiter →', exact: true }).click()
  await first.getByRole('heading', { name: 'Mahlgrad – 4/5', exact: true }).waitFor()
  await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).tap()
  await first.getByRole('heading', { name: 'Ergebnis – 5/5', exact: true }).waitFor()
  await first.screenshot({ path: 'tests/mobile-results.png', animations: 'disabled' })
  await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
  await first.getByRole('slider', { name: 'Dosis', exact: true }).focus()
  await first.keyboard.press('ArrowRight')
  const draftDose = await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuenow')
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('heading', { name: 'Kaffeemenge – 2/5', exact: true }).waitFor()
  assert.equal(await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuenow'), draftDose)
  await first.getByRole('button', { name: 'Weiter →', exact: true }).click()
  assert.equal(await first.locator('#shot-title').textContent(), 'Profil – 3/5')
  await first.goBack()
  await first.getByRole('heading', { name: 'Kaffeemenge – 2/5', exact: true }).waitFor()
  await first.goForward()
  await first.getByRole('heading', { name: 'Profil – 3/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Zurück', exact: true }).click()
  await first.getByRole('heading', { name: 'Kaffeemenge – 2/5', exact: true }).waitFor()
  assert.equal(await first.locator('#shot-title').textContent(), 'Kaffeemenge – 2/5')
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  profiles.push({ id: 'standard-profile', room_id: room.id, name: 'Standard', archived: false, ever_used: true, sort_order: 0 })
  await first.reload(); await openPersonalSettings(first)
  await first.locator('.quick-brew').waitFor()
  await first.getByRole('button', { name: 'Menü', exact: true }).click()
  await first.locator('.menu-about > summary').click()
  assert.equal(await first.locator('.menu-about > p').isVisible(), true)
  await Promise.all([
    first.waitForEvent('load'),
    first.getByRole('button', { name: 'Neu laden', exact: true }).click(),
  ])
  await first.getByRole('link', { name: 'Testküche', exact: true }).waitFor()
  await first.emulateMedia({ reducedMotion: 'reduce' })
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  for (const height of [500, 740, 844, 915]) {
    await first.setViewportSize({ width: 412, height })
    let grindPosition
    for (const [index, stage] of [0, 2, 3, 1, 4].entries()) {
      await first.locator('.step-track button').nth(index).click()
      const layout = await first.evaluate(() => ({
        gap: innerHeight - document.querySelector('.shot-form').getBoundingClientRect().bottom,
        overflow: document.documentElement.scrollHeight - innerHeight,
        actionsBottom: document.querySelector('.wizard-actions').getBoundingClientRect().bottom,
      }))
      assert.ok(layout.gap >= 0 && layout.gap <= 16, `Step ${stage} at ${height}: unused bottom gap ${layout.gap}`)
      assert.ok(layout.overflow <= 1, `Step ${stage} at ${height}: document overflow ${layout.overflow}`)
      assert.ok(layout.actionsBottom <= height, 'Wizard actions stay in view')
      if (stage === 1) {
        grindPosition = await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).boundingBox()
        assert.equal(await first.locator('.wizard-fields select').count(), 0, 'Single grinder needs no selector')
        const positions = await first.locator('.dial-adjuster').evaluate(el => {
          const row = el.getBoundingClientRect(), wheel = el.querySelector('.dial').getBoundingClientRect()
          const buttons = [...el.querySelectorAll(':scope > button')].map(button => button.getBoundingClientRect())
          return { left: buttons[0].x + buttons[0].width / 2, right: buttons[1].x + buttons[1].width / 2, expectedLeft: (row.left + wheel.left) / 2, expectedRight: (row.right + wheel.right) / 2 }
        })
        assert.ok(Math.abs(positions.left - positions.expectedLeft) < 1 && Math.abs(positions.right - positions.expectedRight) < 1, 'Buttons centered in the space beside the wheel')
      }
      if (stage === 2) {
        const dosePosition = await first.getByRole('slider', { name: 'Dosis', exact: true }).boundingBox()
        assert.ok(dosePosition.width > 150 && dosePosition.height >= 150, 'Basket has a usable vertical drag area')
      }
      if ((stage === 1 || stage === 2) && height >= 740) {
        const field = await first.locator('.shot-form > form > .wizard-fields').evaluate(el => ({ height: el.clientHeight, scroll: el.scrollHeight, dial: el.querySelector('.dial')?.getBoundingClientRect().height, children: [...el.children].map(child => [child.className, child.getBoundingClientRect().height]) }))
        assert.ok(field.scroll <= field.height + 1, `Dial and controls fit: ${stage}/${height} ${JSON.stringify(field)}`)
      }
    }
  }
  await first.setViewportSize({ width: 390, height: 844 })
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  for (const pageName of ['Verlauf', 'Bohnen', 'Einstellungen', 'Start']) {
    await first.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: pageName, exact: true }).click()
    const fixedTitle = first.locator(pageName === 'Start' ? 'header .app-brand' : '.page-title')
    const titleTop = await fixedTitle.evaluate(el => el.getBoundingClientRect().top)
    await first.locator('.room-content').evaluate(el => { el.scrollTop = 10000 })
    if (pageName === 'Bohnen') assert.equal(await first.locator('.room-content').evaluate(el => el.scrollTop), 0, 'Short bean list has no empty scroll area')
    assert.equal(await fixedTitle.evaluate(el => el.getBoundingClientRect().top), titleTop, 'Page title stays fixed')
    assert.equal(await first.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), true, 'No document scroll on ' + pageName)
    await first.locator('.quick-brew').click()
    await first.locator('.shot-form').waitFor()
    assert.equal(await first.locator('.quick-brew').count(), 0)
    await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  }

  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  const presetSettings = first.getByRole('region', { name: 'Vordefinierte Kaffeemengen', exact: true })
  await presetSettings.getByLabel('Menge (g)', { exact: true }).fill('18,5')
  await presetSettings.getByRole('button', { name: 'Hinzufügen', exact: true }).click()
  await presetSettings.getByRole('switch', { name: '19 g aktiv', exact: true }).click()
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  assert.equal(await presetSettings.getByRole('switch', { name: '19 g aktiv', exact: true }).getAttribute('aria-checked'), 'false')
  assert.equal(await presetSettings.getByRole('switch', { name: '18,5 g aktiv', exact: true }).getAttribute('aria-checked'), 'true')
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
  assert.equal(await first.locator('.dose-presets').getByRole('button', { name: '19 g', exact: true }).count(), 0)
  assert.equal(await first.locator('.dose-presets').getByRole('button', { name: '18,5 g', exact: true }).count(), 1)
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  await presetSettings.getByRole('switch', { name: '19 g aktiv', exact: true }).click()
  await presetSettings.getByRole('button', { name: '18,5 g entfernen', exact: true }).click()
  assert.equal(await presetSettings.getByRole('switch', { name: '18,5 g aktiv', exact: true }).count(), 0)
  await first.getByLabel('Minimum (g)', { exact: true }).fill('9')
  await first.getByLabel('Maximum (g)', { exact: true }).fill('24')
  await first.getByRole('button', { name: 'Mengenbereich speichern', exact: true }).click()
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  assert.equal(await first.getByLabel('Minimum (g)', { exact: true }).inputValue(), '9')
  assert.equal(await first.getByLabel('Maximum (g)', { exact: true }).inputValue(), '24')
  await first.getByLabel('Maximum (g)', { exact: true }).fill('8')
  await first.getByRole('button', { name: 'Mengenbereich speichern', exact: true }).click()
  assert.equal(await first.evaluate(() => JSON.parse(localStorage.getItem('espresso-diary-dose-range')).max), 24)
  await first.getByLabel('Minimum (g)', { exact: true }).fill('7')
  await first.getByLabel('Maximum (g)', { exact: true }).fill('25')
  await first.getByRole('button', { name: 'Mengenbereich speichern', exact: true }).click()
  await first.getByRole('button', { name: 'Dunkel', exact: true }).click()
  assert.equal(await first.locator('html').getAttribute('data-theme'), 'dark')
  assert.equal(await first.locator('meta[name="color-scheme"]').getAttribute('content'), 'dark')
  assert.equal(await first.locator('body').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(25, 23, 20)')
  assert.match(await first.locator('.bottom-nav').evaluate(el => getComputedStyle(el).backgroundColor), /0\.48\)/, 'Floating navigation remains translucent in dark mode')
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await first.locator('html').getAttribute('data-theme'), 'dark')
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  await first.screenshot({ path: 'tests/mobile-dark-settings.png', fullPage: true, animations: 'disabled' })
  await first.getByRole('button', { name: 'Hell', exact: true }).click()
  await first.emulateMedia({ colorScheme: 'dark' })
  assert.equal(await first.locator('html').getAttribute('data-theme'), 'light')
  await first.getByRole('button', { name: 'Automatisch', exact: true }).click()
  assert.equal(await first.locator('html').getAttribute('data-theme'), 'dark')
  await first.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await first.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  assert.equal(await first.locator('.appearance').evaluate(el => getComputedStyle(el).animationName), 'none')
  await first.emulateMedia({ reducedMotion: 'no-preference' })
  assert.equal(await first.getByLabel('Dosis · pro Zug').inputValue(), '20')
  assert.equal(await first.getByLabel('Output · pro Zug').inputValue(), '20')
  // Keep the existing fine-grained dial regression below at its original scale.
  for (const label of ['Dosis', 'Output', 'Laufzeit', 'Solltemperatur']) await first.getByLabel(settingLabel(label)).selectOption('6')
  await first.getByRole('button', { name: 'Start', exact: true }).click()


  await mobile.setOffline(true)
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('link', { name: 'Testküche', exact: true }).waitFor()
  await first.getByRole('button', { name: /Neuer Bezug/ }).first().click()
  await first.getByRole('button', { name: /Casa Blend/ }).click()
  await first.getByRole('heading', { name: 'Kaffeemenge – 2/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Dosis erhöhen' }).click({ clickCount: 2 })
  await first.getByRole('button', { name: 'Weiter →' }).click()
  await first.getByRole('heading', { name: 'Profil – 3/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Weiter →' }).click()
  await first.getByRole('heading', { name: 'Mahlgrad – 4/5', exact: true }).waitFor()
  for (const height of [844, 740]) {
    await first.setViewportSize({ width: 390, height })
    assert.equal(await first.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), true, 'Mahlgrad should fit viewport at ' + height)
  }
  const beforeMenu = await first.locator('.shot-form').boundingBox()
  await first.getByRole('button', { name: 'Menü', exact: true }).click()
  await first.getByRole('navigation', { name: 'Konto und Räume' }).waitFor()
  const afterMenu = await first.locator('.shot-form').boundingBox()
  assert.equal(beforeMenu.y, afterMenu.y)
  assert.equal(await first.getByRole('button', { name: 'Abmelden' }).isVisible(), true)
  await first.keyboard.press('Escape')
  assert.equal(await first.getByRole('button', { name: 'Menü', exact: true }).getAttribute('aria-expanded'), 'false')
  await first.getByRole('button', { name: 'Menü', exact: true }).click()
  await first.screenshot({ path: 'tests/mobile-menu.png' })
  await first.locator('main').click({ position: { x: 2, y: 400 } })
  assert.equal(await first.getByRole('button', { name: 'Menü', exact: true }).getAttribute('aria-expanded'), 'false')
  await first.screenshot({ path: 'tests/mobile-grind.png' })
  await first.setViewportSize({ width: 390, height: 844 })
  await first.getByRole('button', { name: 'Mahlgrad erhöhen' }).click()
  await first.getByRole('button', { name: 'Mahlgrad erhöhen' }).click()
  await first.getByRole('button', { name: 'Weiter →' }).click()
  assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  for (let i = 0; i < 4; i++) await first.getByRole('button', { name: 'Output erhöhen' }).click()
  await first.screenshot({ path: 'tests/mobile-wizard.png', fullPage: true, animations: 'disabled' })
  await first.getByRole('button', { name: 'Bezug speichern' }).click()
  await first.getByText('Wartet auf Synchronisierung').waitFor()
  await first.reload(); await openPersonalSettings(first)
  await first.getByText('Wartet auf Synchronisierung').waitFor()
  assert.equal(shots.length, 0)

  await mobile.setOffline(false)
  await second.getByLabel('Output', { exact: true }).filter({ hasText: '40' }).first().waitFor({ timeout: 25000 })
  await first.getByText('Wartet auf Synchronisierung').waitFor()
  await mobile.setOffline(true)
  await mobile.setOffline(false)
  await first.getByText('Wartet auf Synchronisierung').waitFor({ state: 'hidden' })
  assert.equal(writeAttempts, 2)
  assert.equal(shots.length, 1)
  assert.equal(shots[0].grind, 0.2)
  assert.equal(shots[0].dose, 19)
  assert.equal(shots[0].bean_id, beans[0].id)
  assert.equal(shots[0].basket_id, basket.id)
  assert.equal(shots[0].author_name, 'Alex')
  await first.locator('.entry-author').filter({ hasText: 'Alex' }).waitFor()
  await second.locator('.history-entry').first().locator('.rating-star svg').last().click()
  assert.equal(await second.getByRole('dialog').getByRole('button', { name: '5 Sterne', exact: true }).isDisabled(), true)
  await second.keyboard.press('Escape')
  await second.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await first.locator('.history-entry').first().locator('.rating-row button').count(), 0)
  await first.locator('.history-entry').first().locator('.rating-star svg').last().tap()
  await first.getByRole('dialog').getByRole('button', { name: '5 Sterne', exact: true }).click()
  await first.getByRole('dialog').getByText('5 von 5 Sternen', { exact: true }).waitFor()
  assert.equal(shots[0].rating, 5)
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('img', { name: '5 von 5 Sternen', exact: true }).waitFor()
  await first.locator('.entry-copy').first().click()
  await first.getByRole('dialog').getByRole('button', { name: '1 Stern', exact: true }).click()
  await first.getByRole('dialog').getByText('1 von 5 Sternen', { exact: true }).waitFor()
  assert.equal(shots[0].rating, 1)
  await first.getByRole('dialog').getByRole('button', { name: '1 Stern', exact: true }).click()
  await first.getByRole('dialog').getByText('Noch nicht bewertet', { exact: true }).waitFor()
  assert.equal(shots[0].rating, null)
  await first.keyboard.press('Escape')
  await first.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await first.getByRole('dialog').count(), 0)
  await first.locator('.entry-copy').first().click()
  const shotPopup = first.getByRole('dialog')
  await shotPopup.waitFor()
  await shotPopup.getByRole('button', { name: '5 Sterne', exact: true }).click()
  await shotPopup.getByText('5 von 5 Sternen', { exact: true }).waitFor()
  await shotPopup.getByRole('button', { name: 'Gröber', exact: true }).click()
  await first.waitForFunction(() => document.querySelector('.shot-dialog .advice-options button[aria-pressed="true"]')?.textContent === 'Gröber')
  await shotPopup.getByText('Nächster Mahlgrad: Gröber', { exact: true }).waitFor()
  assert.equal(shots[0].grind_advice, 'coarser')
  assert.equal(await shotPopup.getByRole('button', { name: 'Empfehlung speichern', exact: true }).count(), 0)
  await shotPopup.getByRole('button', { name: 'Wert', exact: true }).click()
  await shotPopup.getByText('Empfehlung gespeichert.', { exact: true }).waitFor()
  await shotPopup.getByRole('slider', { name: 'Empfohlener Mahlgrad', exact: true }).press('ArrowUp')
  await shotPopup.getByText('Empfehlung gespeichert.', { exact: true }).waitFor()
  assert.equal(shots[0].grind_advice, 'exact')
  assert.equal(shots[0].grind_target, 0.3)
  await shotPopup.getByRole('button', { name: 'Keine', exact: true }).click()
  await shotPopup.getByText('Empfehlung gespeichert.', { exact: true }).waitFor()
  assert.equal(shots[0].grind_advice, null)
  assert.equal(shots[0].grind_target, null)
  await shotPopup.screenshot({ path: 'tests/material-shot-details.png' })
  await shotPopup.locator('.entry-detail-body .meta').first().click()
  assert.equal(await shotPopup.isVisible(), true)
  await first.keyboard.press('Escape')
  await shotPopup.waitFor({ state: 'hidden' })
  await first.locator('.history-entry').first().focus()
  await first.keyboard.press('Enter')
  await shotPopup.waitFor()
  await shotPopup.getByRole('button', { name: 'Übersicht schließen', exact: true }).click()
  await shotPopup.waitFor({ state: 'hidden' })
  assert.equal(await first.locator('.history-entry').first().evaluate(el => el === document.activeElement), true)
  await first.getByRole('button', { name: /Neuer Bezug/ }).first().click()
  await first.getByRole('button', { name: /Casa Blend/ }).waitFor()
  await first.getByRole('button', { name: 'Weiter →' }).click()
  await first.getByRole('button', { name: 'Weiter →' }).click()
  await first.getByRole('button', { name: 'Weiter →' }).click()
  assert.equal(await first.getByRole('slider', { name: 'Mahlgrad' }).getAttribute('aria-valuenow'), '0.2')
  await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
  assert.equal(await first.getByRole('slider', { name: 'Dosis' }).getAttribute('aria-valuenow'), '19')
  const dial = first.getByRole('slider', { name: 'Dosis' }); await dial.scrollIntoViewIfNeeded(); await settleHeader(first); const rect = await dial.boundingBox()
  const fillBefore = Number(await first.locator('.basket-coffee').getAttribute('height'))
  await first.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await first.mouse.down(); await first.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2 - 80); await first.mouse.up()
  assert.ok(Number(await dial.getAttribute('aria-valuenow')) > 19)
  assert.ok(Number(await first.locator('.basket-coffee').getAttribute('height')) > fillBefore)
  await dial.press('ArrowDown')
  for (const height of [844, 740]) {
    await first.setViewportSize({ width: 390, height })
    assert.equal(await first.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), true, 'Dose should fit viewport at ' + height)
  }
  await first.screenshot({ path: 'tests/mobile-dose-compact.png' })
  await first.setViewportSize({ width: 390, height: 844 })
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  await first.screenshot({ path: 'tests/mobile-home.png', fullPage: true, animations: 'disabled' })
  await first.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await first.locator('.brew-hero').evaluate(el => getComputedStyle(el).transitionDuration), '0s')
  assert.equal(await first.locator('.bottom-nav button[aria-current="page"] > span').evaluate(el => getComputedStyle(el).animationName), 'none')
  await first.emulateMedia({ reducedMotion: 'no-preference' })
  await first.getByRole('button', { name: 'Bohnen', exact: true }).click()
  assert.equal(await first.locator('.page-title').textContent(), 'Bohnen')
  await first.getByRole('button', { name: '＋ Bohne', exact: true }).click()
  await first.getByLabel('Kaffeesorte').fill('Neue Bohne')
  await first.getByLabel('Rösterei · optional').fill('Lokale Rösterei')
  await first.evaluate(async () => {
    const image = await (await fetch('/icon-192.png')).blob()
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])
  })
  await first.getByLabel('Kaffeesorte').focus()
  await first.keyboard.press('Control+v')
  await first.getByRole('button', { name: 'Foto ändern' }).waitFor()
  await first.locator('.photo-picker').screenshot({ path: 'tests/photo-picker.png' })
  await first.getByRole('button', { name: 'Bohne speichern' }).click()
  await first.getByText('Neue Bohne', { exact: true }).waitFor()
  assert.equal(beans.length, 2)
  assert.ok(beans[1].photo_path)
  assert.equal(photos.size, 1)
  const card = first.locator('.bean-card').filter({ hasText: 'Neue Bohne' })
  await card.locator('img').waitFor()
  assert.equal(await card.locator('img').evaluate(img => getComputedStyle(img).objectFit), 'cover')
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Bohnen', exact: true }).click()
  await card.locator('img').waitFor()
  await card.getByRole('button', { name: 'Bearbeiten' }).click()
  await first.getByRole('button', { name: 'Foto entfernen' }).click()
  await first.getByRole('button', { name: 'Bohne speichern' }).click()
  await card.locator('img').waitFor({ state: 'hidden' })
  assert.equal(beans[1].photo_path, null)
  assert.equal(photos.size, 0)
  for (let i = 0; i < 8; i++) beans.push({ id: 'selection-' + i, room_id: room.id, name: ['Colombia', 'Brasil', 'Ethiopia', 'House Blend', 'Decaf', 'Kenya', 'Guatemala', 'India'][i], roaster: 'Rösterei am Markt', archived: false })
  for (let i = 0; i < 3; i++) shots.push({ ...shots[0], id: 'recent-' + i, bean_id: beans[i + 2].id, brewed_at: new Date(Date.now() + i * 1000).toISOString() })
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: /Neuer Bezug/ }).first().click()
  await first.locator('.recent-beans .bean-picture-card').nth(2).waitFor()
  assert.equal(await first.locator('.recent-beans .bean-picture-card').count(), 3)
  assert.equal(await first.getByRole('combobox').count(), 0)
  assert.equal(await first.locator('.recent-beans .bean-picture-card strong').first().textContent(), 'Ethiopia')
  assert.equal(await first.locator('.bean-scroll-list .bean-picture-card').count(), 7)
  assert.equal(await first.getByRole('button', { name: 'Ohne Bohne fortfahren' }).count(), 0)
  for (const height of [844, 740]) { await first.setViewportSize({width:390,height}); assert.equal(await first.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), true, 'Beans fit viewport ' + height) }
  for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 600 }, { width: 800, height: 1100 }]) {
    await first.setViewportSize(viewport)
    const layout = await first.locator('.wizard-fields').evaluate(el => {
      const recent = el.querySelector('.recent-bean-section').getBoundingClientRect()
      const list = el.querySelector('.bean-scroll-list').getBoundingClientRect()
      const card = el.querySelector('.bean-scroll-list .bean-picture-card').getBoundingClientRect()
      const footer = document.querySelector('.wizard-actions').getBoundingClientRect()
      return { beside: list.left > recent.right, visible: card.top >= list.top && card.bottom <= list.bottom, height: list.height, clear: list.bottom <= footer.top }
    })
    assert.ok(layout.beside && layout.visible && layout.height > 230, 'Tablet shows full library cards beside recent beans: ' + JSON.stringify({ viewport, layout }))
    await first.screenshot({ path: 'tests/tablet-beans-' + viewport.width + '.png', animations: 'disabled' })
  }

  await first.setViewportSize({width:390,height:844})
  assert.equal(await first.locator('.bean-scroll-list').evaluate(el => getComputedStyle(el).overflowY), 'visible')
  assert.equal(await first.locator('.shot-form').evaluate(el => el.scrollHeight > el.clientHeight), true)
  await first.getByRole('button', { name: /India/ }).click()
  await first.getByRole('heading', { name: 'Kaffeemenge – 2/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Zurück', exact: true }).click()
  assert.equal(await first.getByRole('button', { name: /India/ }).getAttribute('aria-pressed'), 'true')
  await first.getByRole('button', { name: /Colombia/ }).click()
  await first.getByRole('heading', { name: 'Kaffeemenge – 2/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Zurück', exact: true }).click()
  assert.equal(await first.getByRole('button', { name: /Colombia/ }).getAttribute('aria-pressed'), 'true')
  assert.equal((await first.locator('.recent-beans .bean-picture').first().boundingBox()).width, 56)
  await first.screenshot({ path: 'tests/mobile-bean-selection.png', fullPage: true, animations: 'disabled' })
  assert.equal(await first.locator('.bean-scroll-list .bean-picture').evaluateAll(elements => elements.every(el => {
    const picture = el.getBoundingClientRect()
    const content = el.firstElementChild.getBoundingClientRect()
    return Math.abs(picture.height - picture.width) <= 2 && content.bottom <= picture.bottom + 1
  })), true, 'Bean pictures preserve their ratio and keep placeholders inside their cards')
  const cardLayout = await first.locator('.bean-scroll-list .bean-picture-card').evaluateAll(elements => elements.map(el => {
    const card = el.getBoundingClientRect(), picture = el.querySelector('.bean-picture').getBoundingClientRect()
    return { top: card.top, bottom: card.bottom, pictureBottom: picture.bottom }
  }))
  assert.ok(cardLayout.every((card, index) => card.pictureBottom <= card.bottom && (index < 3 || card.top >= cardLayout[index - 3].bottom)), 'Bean grid rows must not overlap: ' + JSON.stringify(cardLayout))
  await first.emulateMedia({ colorScheme: 'dark' })
  await first.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await first.screenshot({ path: 'tests/mobile-dark-beans.png', fullPage: true, animations: 'disabled' })
  await first.emulateMedia({ colorScheme: 'light' })
  assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  assert.equal(await first.locator('.page-title').textContent(), 'Einstellungen')
  await first.getByRole('switch', { name: 'Material You', exact: true }).click()
  await first.getByRole('button', { name: 'Eigene Farbe', exact: true }).click()
  const surfaceBefore = await first.locator('body').evaluate(el => getComputedStyle(el).backgroundColor)
  await first.getByRole('button', { name: 'Ozean', exact: true }).click()
  assert.notEqual(await first.locator('body').evaluate(el => getComputedStyle(el).backgroundColor), surfaceBefore)
  assert.equal(await first.locator('html').getAttribute('data-palette'), 'custom')
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await first.locator('html').getAttribute('data-palette'), 'custom')
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  assert.equal(await first.getByRole('button', { name: 'Ozean', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await first.locator('input[type=color]').count(), 0)
  await first.locator('.you-colors').screenshot({ path: 'tests/material-palettes.png' })
  await first.getByRole('switch', { name: 'Material You', exact: true }).click()
  assert.equal(await first.locator('html').getAttribute('data-palette'), 'default')
  assert.equal(await first.getByRole('heading', { name: 'Testküche', exact: true }).count(), 0)
  assert.equal(await first.locator('.settings-hub .settings-group').count(), 6)
  assert.equal(await first.locator('.settings-hub .settings-group[open]').count(), 0)
  await first.screenshot({ path: 'tests/mobile-settings.png', fullPage: true, animations: 'disabled' })
  await first.locator('.settings-group > summary').filter({ hasText: 'Mühlen' }).click()
  const grinderSettings = first.locator('.settings-group').filter({ has: first.locator('summary').filter({ hasText: 'Mühlen' }) })
  await grinderSettings.getByRole('button', { name: 'Bearbeiten' }).click()
  await grinderSettings.getByLabel('Hersteller', { exact: true }).waitFor()
  assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await grinderSettings.getByLabel('Hersteller', { exact: true }).focus()
  await first.keyboard.press('Control+v')
  await grinderSettings.locator('.photo-edit img').waitFor()
  assert.equal(await grinderSettings.getByLabel('Hersteller', { exact: true }).inputValue(), 'Eureka')
  await first.evaluate(async () => { await navigator.clipboard.writeText('Testmodell') })
  await grinderSettings.getByLabel('Modell', { exact: true }).fill('')
  await first.keyboard.press('Control+v')
  assert.equal(await grinderSettings.getByLabel('Modell', { exact: true }).inputValue(), 'Testmodell')
  await grinderSettings.getByRole('button', { name: 'Abbrechen' }).click()
  await first.locator('.settings-group > summary').filter({ hasText: 'Siebe' }).click()
  const basketSettings = first.locator('.settings-group').filter({ has: first.locator('summary').filter({ hasText: 'Siebe' }) })
  await basketSettings.getByRole('button', { name: 'Bearbeiten' }).click()
  assert.equal(await basketSettings.locator('.basket-preview svg image[clip-path]').count(), 6)
  assert.equal(await basketSettings.locator('.basket-preview').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
  await basketSettings.locator('.basket-images').screenshot({ path: 'tests/basket-previews.png' })
  assert.deepEqual(await first.evaluate(async () => {
    const results = []
    for (const id of ['7g','14g','18g','20g','22g','stepdown']) {
      const img = new Image(); img.src = '/baskets/' + id + '.svg'; await img.decode()
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256
      const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0)
      results.push([ctx.getImageData(0,0,1,1).data[3], ctx.getImageData(128,128,1,1).data[3]])
    }
    return results
  }), Array.from({length:6}, () => [0,255]), 'Built-in baskets have transparent backgrounds')

  await first.evaluate(async () => { const image = await (await fetch('/icon-192.png')).blob(); await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]) })
  await basketSettings.getByLabel('Name', { exact: true }).focus()
  await first.keyboard.press('Control+v')
  await basketSettings.locator('.photo-edit img').waitFor()
  assert.equal(await basketSettings.getByLabel('Name', { exact: true }).inputValue(), basket.name)
  await basketSettings.getByRole('button', { name: 'Abbrechen' }).click()
  await first.locator('.settings-group > summary').filter({ hasText: 'Import' }).click()
  assert.equal(await first.getByRole('switch', { name: 'GaggiMate-Import', exact: true }).isChecked(), true)
  for (let i = 0; i < 4; i++) baskets.push({ id: 'basket-' + i, room_id: room.id, name: 'Präzisionssieb ' + (16 + i * 2), capacity: 16 + i * 2, archived: false })
  for (let i = 0; i < 3; i++) shots.push({ ...shots[0], id: 'basket-shot-' + i, basket_id: baskets[i + 1].id, brewed_at: new Date(Date.now() + (i + 10) * 1000).toISOString() })
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: /Neuer Bezug/ }).first().click()
  await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge' }).click()
  const recentBaskets = first.getByRole('region', { name: 'Zuletzt verwendete Siebe', exact: true })
  await recentBaskets.getByRole('button').nth(2).waitFor()
  assert.equal(await recentBaskets.getByRole('button').count(), 3)
  assert.equal(await recentBaskets.locator('strong').first().textContent(), 'Präzisionssieb 20')
  assert.equal(await recentBaskets.getByRole('button', { name: /Präzisionssieb 20/ }).getAttribute('aria-pressed'), 'true')
  assert.equal(await first.getByRole('combobox').count(), 0)
  await first.locator('.basket-more > summary').click()
  assert.equal(await first.getByRole('region', { name: 'Siebliste', exact: true }).getByRole('button').count(), 2)
  await first.getByRole('button', { name: /Präzisionssieb 22/ }).click()
  await first.getByRole('button', { name: 'Weiter →' }).click()
  await first.getByRole('button', { name: 'Zurück', exact: true }).click()
  await first.locator('.basket-more > summary').click()
  assert.equal(await first.getByRole('button', { name: /Präzisionssieb 22/ }).getAttribute('aria-pressed'), 'true')
  assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await first.locator('.basket-picker').screenshot({ path: 'tests/mobile-basket-selection.png' })
  await first.getByRole('button', { name: 'Weiter →' }).click()
  for (const viewport of [{ width: 1024, height: 800 }, { width: 390, height: 844 }]) {
    await first.setViewportSize(viewport)
    assert.ok(await first.locator('.wizard-fields').evaluate(el => el.querySelector('.profile-options').getBoundingClientRect().top - el.getBoundingClientRect().top < 12), 'Profile list starts at the top')
  }
  await first.getByRole('button', { name: '＋ Neues Profil' }).click()
  await first.getByLabel('Profilname', { exact: true }).fill('Spontaner Espresso')
  await first.getByRole('button', { name: 'Profil hinzufügen', exact: true }).click()
  await first.getByRole('button', { name: /Spontaner Espresso/ }).waitFor()
  assert.equal(await first.getByRole('button', { name: /Spontaner Espresso/ }).getAttribute('aria-pressed'), 'true')
  assert.equal(profiles.at(-1).name, 'Spontaner Espresso')
  await first.locator('.profile-options').getByRole('button', { name: /Spontaner Espresso/ }).click()
  await first.getByRole('heading', { name: 'Mahlgrad – 4/5', exact: true }).waitFor()
  await first.getByRole('button', { name: 'Zurück', exact: true }).click()
  await first.getByRole('heading', { name: 'Profil – 3/5', exact: true }).waitFor()
  assert.equal(await first.locator('.profile-options').getByRole('button', { name: /Spontaner Espresso/ }).getAttribute('aria-pressed'), 'true')
  await first.locator('.profile-options').getByRole('button', { name: /Ohne Profil/ }).click()
  assert.equal(await first.locator('.shot-form').getAttribute('data-step'), '1')
  await first.getByRole('button', { name: 'Zurück', exact: true }).click()
  assert.equal(await first.locator('.profile-options').getByRole('button', { name: /Ohne Profil/ }).getAttribute('aria-pressed'), 'true')
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  const profileGroup = first.locator('.settings-group').filter({ has: first.locator('summary strong', { hasText: 'Bezugsprofile' }) })
  await profileGroup.locator(':scope > summary').click()
  assert.equal(await profileGroup.getByRole('button', { name: 'Standard löschen', exact: true }).count(), 0)
  const dragHandle = profileGroup.getByRole('button', { name: 'Spontaner Espresso verschieben', exact: true })
  await dragHandle.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await settleHeader(first)
  const dragFrom = await dragHandle.boundingBox()
  const dragTo = await profileGroup.getByRole('button', { name: 'Standard verschieben', exact: true }).boundingBox()
  const profileTouch = await mobile.newCDPSession(first)
  const dragX = dragFrom.x + dragFrom.width / 2
  const dragStartY = dragFrom.y + dragFrom.height / 2
  const dragEndY = dragTo.y + dragTo.height / 2
  await profileTouch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: dragX, y: dragStartY }] })
  for (let step = 1; step <= 8; step++) await profileTouch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: dragX, y: dragStartY + (dragEndY - dragStartY) * step / 8 }] })
  await profileTouch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await first.waitForFunction(() => document.querySelector('.profile-admin-list > li > span')?.textContent === 'Spontaner Espresso')
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  await profileGroup.locator(':scope > summary').click()
  assert.equal(await profileGroup.locator('.profile-admin-list > li > span').first().textContent(), 'Spontaner Espresso')
  const spontaneous = profileGroup.locator('li').filter({ has: first.locator('span', { hasText: /^Spontaner Espresso$/ }) })
  await spontaneous.getByRole('button', { name: 'Archivieren', exact: true }).click()
  await profileGroup.locator('.archived-profiles').waitFor()
  assert.equal(await profileGroup.getByRole('button', { name: 'Aktivieren', exact: true }).isVisible(), false)
  await profileGroup.locator('.archived-profiles > summary').click()
  await profileGroup.getByRole('button', { name: 'Aktivieren', exact: true }).click()
  await profileGroup.getByRole('button', { name: 'Spontaner Espresso löschen', exact: true }).click()
  await profileGroup.getByRole('button', { name: 'Spontaner Espresso löschen', exact: true }).waitFor({ state: 'detached' })
  assert.equal(profiles.some(p => p.name === 'Spontaner Espresso'), false)
  for (const [label, revolution] of [['Dosis', '20'], ['Output', '20'], ['Laufzeit', '60'], ['Solltemperatur', '10']]) {
    await first.getByLabel(settingLabel(label)).selectOption(revolution)
  }
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  assert.equal(await first.getByLabel('Dosis · pro Zug').inputValue(), '20')
  await first.screenshot({ path: 'tests/mobile-dial-settings.png', fullPage: true, animations: 'disabled' })
  await first.getByRole('button', { name: /Neuer Bezug/ }).first().click()
  await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge' }).click()
  await first.getByRole('button', { name: 'Wert direkt eingeben', exact: true }).click()
  await first.getByLabel('Dosis direkt', { exact: true }).fill('18')
  await first.getByRole('button', { name: 'Dosis erhöhen' }).click()
  assert.equal(await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuenow'), '18.5')
  await first.getByLabel('Dosis direkt', { exact: true }).fill('18.5')
  assert.equal(await first.getByRole('slider', { name: 'Dosis', exact: true }).getAttribute('aria-valuenow'), '18.5')
  await first.getByRole('button', { name: 'Schritt 5: Ergebnis' }).click()
  async function turn(label, degrees) {
    const dial = first.getByRole('slider', { name: label, exact: true })
    await dial.scrollIntoViewIfNeeded()
  await settleHeader(first)
    const box = await dial.boundingBox()
    const x = box.x + box.width / 2, y = box.y + box.height / 2, radius = box.width * .44
    await first.mouse.move(x, y - radius)
    await first.mouse.down()
    for (let step = 1; step <= 60; step++) {
      const angle = (-90 + degrees * step / 60) * Math.PI / 180
      await first.mouse.move(x + radius * Math.cos(angle), y + radius * Math.sin(angle))
    }
    await first.mouse.up()
  }
  for (const [label, initial, expected] of [['Output', '40', '35'], ['Laufzeit', '90', '75']]) {
    const control = first.locator('.vertical-control').filter({ has: first.getByRole('slider', { name: label, exact: true }) })
    await control.locator('.precise > summary').click()
    await first.getByLabel(label + ' direkt', { exact: true }).fill(initial)
    await dragVertical(first, label, 240)
    assert.equal(await first.getByRole('slider', { name: label, exact: true }).getAttribute('aria-valuenow'), expected)
  }
  await first.getByText('Weitere Angaben & Import', { exact: true }).click()
  await turn('Solltemperatur', 360)
  assert.equal(await first.getByRole('slider', { name: 'Solltemperatur' }).getAttribute('aria-valuenow'), '103')
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Verlauf', exact: true }).click()
  const entries = first.locator('.history-entry')
  await entries.first().waitFor()
  const entryCount = await entries.count()
  await first.getByRole('searchbox', { name: 'Bezüge durchsuchen' }).fill('keine-passende-bohne-xyz')
  await first.getByText('Keine Bezüge gefunden.', { exact: true }).waitFor()
  assert.equal(await entries.count(), 0)
  await first.getByRole('button', { name: 'Filter zurücksetzen', exact: true }).click()
  await first.waitForFunction(count => document.querySelectorAll('.history-entry').length === count, entryCount)
  assert.equal(await entries.count(), entryCount)
  await first.getByRole('button', { name: 'Filter', exact: true }).click()
  await first.locator('.history-filters').getByLabel('Person', { exact: true }).selectOption(accounts['alex@example.test'].id)
  await entries.first().waitFor()
  assert.ok(await entries.count() > 0)
  await first.getByRole('button', { name: 'Filter zurücksetzen', exact: true }).click()
  await first.getByRole('button', { name: 'Filter', exact: true }).click()
  const touch = await mobile.newCDPSession(first)
  async function swipe(distance) {
    const copy = entries.first().locator('.entry-copy')
    await copy.scrollIntoViewIfNeeded()
  await settleHeader(first)
    const box = await copy.boundingBox()
    const x = box.x + box.width - 5, y = box.y + 5
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let step = 1; step <= 12; step++) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + distance * step / 12, y }] })
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await swipe(-45)
  assert.equal(await entries.count(), entryCount, 'Short swipe does not delete')
  assert.equal(await first.getByRole('dialog').count(), 0, 'Swipe does not open the overview')
  await swipe(-120)
  await first.getByRole('button', { name: 'Rückgängig', exact: true }).waitFor()
  assert.equal(await entries.count(), entryCount - 1)
  assert.equal(shots.filter(shot => shot.deleted_at).length, 0, 'Deletion is deferred during undo window')
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Rückgängig', exact: true }).click()
  await first.getByRole('button', { name: 'Verlauf', exact: true }).click()
  assert.equal(await entries.count(), entryCount)
  await first.screenshot({ path: 'tests/mobile-swipe-history.png', fullPage: true, animations: 'disabled' })
  assert.equal(await first.locator('.swipe-delete-hint').first().isVisible(), false, 'Delete background stays hidden when not swiping')
  rejectDeletion = true
  await swipe(-120)
  await first.getByText('Der Bezug konnte nicht gelöscht werden. Prüfe den aktuellen Stand und versuche es erneut.', { exact: true }).waitFor({ timeout: 15000 })
  assert.equal(await entries.count(), entryCount, 'Failed deletion restores the entry')
  rejectDeletion = false
  await swipe(-120)
  await first.locator('.undo-deletion').waitFor({ state: 'hidden', timeout: 15000 })
  assert.equal(shots.filter(shot => shot.deleted_at).length, 1)
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Verlauf', exact: true }).click()
  assert.equal(await entries.count(), entryCount - 1, 'Deletion persists after reload')
  await second.reload(); await openPersonalSettings(second)
  await second.locator('.history-entry').first().waitFor()
  assert.equal(await second.locator('.swipe-delete-hint').count(), 0, 'Other authors cannot be swiped away')
  console.log('Early dark theme, persistent dial revolutions, swipe cancellation, undo, deletion failure and persistence passed.')
  for (const [width, height] of [[768, 1024], [1024, 768], [1440, 900]]) {
    await first.setViewportSize({ width, height })
    await first.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Start', exact: true }).click()
    const rail = await first.locator('.bottom-nav').boundingBox()
    assert.ok(rail.x >= 0 && rail.x <= 8 && rail.width <= 96 && rail.height > 500, 'Expanded layout uses a navigation rail')
    assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'No horizontal overflow on expanded screens')
    await first.screenshot({ path: `tests/expanded-home-${width}.png`, animations: 'disabled' })
    await first.locator('.quick-brew').click()
    await first.locator('.shot-form').waitFor()
    await first.getByRole('button', { name: /Schritt .*: Ergebnis/ }).click()
    const resultLayout = await first.locator('.wizard-fields').evaluate(el => ({ height: el.clientHeight, scroll: el.scrollHeight }))
    assert.ok(resultLayout.height > 200, 'Result has a usable scroll area for feedback')
    const wheels = await first.locator('.result-rollers .vertical-dial').all()
    const left = await wheels[0].boundingBox(), right = await wheels[1].boundingBox()
    assert.ok(right.x > left.x + left.width && Math.abs(left.y - right.y) < 1, 'Expanded result wheels sit side by side')
    await first.screenshot({ path: `tests/expanded-results-${width}.png`, animations: 'disabled' })
    await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  }

  }
  // Touch step navigation uses the same history and draft as the buttons.
  await first.setViewportSize({ width: 390, height: 844 })
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  const stepTouch = await mobile.newCDPSession(first)
  async function swipeStep(dx, dy = 0, cancel = false) {
    const box = await first.locator('#shot-title').boundingBox()
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await stepTouch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let i = 1; i <= 10; i++) await stepTouch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 10, y: y + dy * i / 10 }] })
    const motion = await first.locator('.wizard-fields').evaluate(el => ({ phase: el.dataset.motion, x: new DOMMatrixReadOnly(getComputedStyle(el).transform).m41, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches }))
    if (Math.abs(dx) >= 30 && dy === 0 && !motion.reduced) {
      assert.equal(motion.phase, 'dragging')
      assert.equal(Math.sign(motion.x), Math.sign(dx), 'Step contents follow the finger')
    }
    if (motion.reduced) assert.equal(motion.x, 0, 'Reduced motion disables dragging animation')
    await stepTouch.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
    await first.waitForFunction(() => !document.querySelector('.wizard-fields')?.dataset.motion)
  }
  const currentStep = () => first.locator('.shot-form').getAttribute('data-step')
  await swipeStep(80)
  assert.equal(await currentStep(), '0', 'Swiping back at the first step does not close the form')
  await swipeStep(-30)
  assert.equal(await currentStep(), '0', 'A short gesture is not a step change')
  await swipeStep(-80, 0, true)
  assert.equal(await currentStep(), '0', 'Cancelled gestures do not navigate')
  await swipeStep(-10, 70)
  assert.equal(await currentStep(), '0', 'Vertical gestures do not navigate')
  await first.emulateMedia({ reducedMotion: 'reduce' })
  await swipeStep(-80)
  await first.locator('.shot-form[data-step="2"]').waitFor()
  assert.equal(await first.locator('.wizard-fields').evaluate(el => el.getAnimations().length), 0)
  await swipeStep(80)
  await first.locator('.shot-form[data-step="0"]').waitFor()
  await first.emulateMedia({ reducedMotion: 'no-preference' })
  for (const stage of [2, 3, 1, 4]) {
    await swipeStep(-80)
    await first.locator('.shot-form[data-step="' + stage + '"]').waitFor()
  }
  await first.getByLabel('Notiz', { exact: true }).fill('Swipe-Entwurf')
  const savedCount = shots.length
  await swipeStep(-80)
  assert.equal(await currentStep(), '4', 'Swiping past the last step never saves the shot')
  assert.equal(shots.length, savedCount)
  for (const stage of [1, 3, 2, 0]) {
    await swipeStep(80)
    await first.locator('.shot-form[data-step="' + stage + '"]').waitFor()
  }
  await first.goForward()
  await first.locator('.shot-form[data-step="2"]').waitFor()
  await first.getByRole('button', { name: /Schritt .*: Ergebnis/ }).click()
  await first.locator('.shot-form[data-step="4"]').waitFor()
  assert.equal(await first.getByLabel('Notiz', { exact: true }).inputValue(), 'Swipe-Entwurf')
  await first.reload(); await openPersonalSettings(first)
  await first.locator('.shot-form[data-step="4"]').waitFor()
  assert.equal(await first.getByLabel('Notiz', { exact: true }).inputValue(), 'Swipe-Entwurf')
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  console.log('Touch step navigation, boundaries, cancellation and draft/history preservation passed.')

  lostAcknowledgement = true
  // A non-admin creates a shared flow profile, then logs feedback offline.
  await second.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(second)
  assert.equal(await second.getByText('Raum teilen', { exact: true }).count(), 0)
  const guestProfiles = second.locator('.settings-group').filter({ has: second.locator('summary strong', { hasText: 'Bezugsprofile' }) })
  await guestProfiles.locator(':scope > summary').click()
  await guestProfiles.locator('.profile-create > summary').click()
  await guestProfiles.getByLabel('Profilname', { exact: true }).fill('Gemeinsamer Flow')
  await guestProfiles.getByRole('switch', { name: 'Flow-based', exact: true }).click()
  await guestProfiles.getByRole('button', { name: 'Hinzufügen', exact: true }).click()
  await guestProfiles.getByText('Gemeinsamer Flow', { exact: true }).waitFor()
  await first.reload(); await openPersonalSettings(first)
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  await first.getByRole('button', { name: /Schritt .*: Profil/ }).click()
  await first.locator('.profile-options').getByRole('button', { name: /Gemeinsamer Flow/ }).waitFor()
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)

  await second.locator('.quick-brew').click()
  await second.locator('.shot-form').waitFor()
  await second.getByRole('button', { name: new RegExp(beans[0].name) }).click()
  await second.getByRole('button', { name: /Schritt .*: Profil/ }).click()
  await second.getByRole('button', { name: '＋ Neues Profil', exact: true }).click()
  await second.getByLabel('Profilname', { exact: true }).fill('Gemeinsamer Flow')
  await second.getByRole('button', { name: 'Profil hinzufügen', exact: true }).click()
  await second.getByLabel('Profilname', { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(profiles.filter(p => p.name === 'Gemeinsamer Flow').length, 1)
  await second.locator('.profile-options').getByRole('button', { name: /Gemeinsamer Flow/ }).click()
  await second.locator('.precise > summary').click()
  await second.getByLabel('Mahlgrad direkt', { exact: true }).fill('3')
  await second.getByRole('button', { name: 'Weiter →', exact: true }).click()
  await second.getByLabel('Notiz', { exact: true }).fill('Süß und rund\nNächstes Mal etwas gröber')
  const pressureField = second.getByLabel('Druck', { exact: true })
  await pressureField.fill('9-6')
  assert.equal(await second.getByRole('radio').count(), 4)
  assert.equal(await second.getByRole('combobox', { name: 'Nächster Mahlgrad', exact: true }).count(), 0)
  await second.getByRole('radio', { name: 'Konkreter Wert', exact: true }).check()
  assert.equal(await second.getByRole('slider', { name: 'Empfohlener Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3')
  await dragVertical(second, 'Empfohlener Mahlgrad', -96)
  assert.equal(await second.getByRole('slider', { name: 'Empfohlener Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3.2')
  await dragVertical(second, 'Empfohlener Mahlgrad', 0, 80)
  assert.equal(await second.getByRole('slider', { name: 'Empfohlener Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3.2', 'Horizontal drag is ignored')
  const exactRoller = second.getByRole('slider', { name: 'Empfohlener Mahlgrad', exact: true })
  await exactRoller.press('Home')
  assert.equal(await exactRoller.getAttribute('aria-valuenow'), '0')
  await exactRoller.press('ArrowDown')
  assert.equal(await exactRoller.getAttribute('aria-valuenow'), '0')
  await exactRoller.press('End')
  assert.equal(await exactRoller.getAttribute('aria-valuenow'), '15')
  await exactRoller.press('ArrowUp')
  assert.equal(await exactRoller.getAttribute('aria-valuenow'), '15')
  const preciseTarget = second.locator('.vertical-control').filter({ has: exactRoller })
  await preciseTarget.locator('.precise > summary').click()
  await second.getByLabel('Empfohlener Mahlgrad direkt', { exact: true }).fill('3.2')
  await second.getByRole('radio', { name: 'Gröber', exact: true }).check()
  assert.equal(await second.getByRole('slider', { name: 'Empfohlener Mahlgrad', exact: true }).count(), 0)
  await second.getByRole('radio', { name: 'Konkreter Wert', exact: true }).check()
  await second.reload(); await openPersonalSettings(second)
  assert.equal(await pressureField.inputValue(), '9-6')
  assert.equal(await second.getByRole('slider', { name: 'Empfohlener Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3.2')
  await second.context().setOffline(true)
  await second.getByRole('button', { name: 'Bezug speichern', exact: true }).click()
  await second.getByText('Wartet auf Synchronisierung').waitFor()
  await second.reload(); await openPersonalSettings(second)
  await second.getByText('Wartet auf Synchronisierung').waitFor()
  await second.context().setOffline(false)
  await second.getByText('Wartet auf Synchronisierung').waitFor({ state: 'hidden', timeout: 25000 })
  const feedbackShot = shots.find(s => s.note?.startsWith('Süß und rund'))
  assert.equal(feedbackShot.flow_based, true)
  assert.equal(feedbackShot.pressure_text, '9-6')
  assert.equal(feedbackShot.grind, 3)
  assert.equal(feedbackShot.grind_target, 3.2)
  beans.push({ id: crypto.randomUUID(), room_id: room.id, name: 'Feedback Bohne B', roaster: '', archived: false })
  shots.push({ ...feedbackShot, id: crypto.randomUUID(), bean_id: beans.at(-1).id, grind: 5, note: null, grind_advice: null, grind_target: null, brewed_at: new Date(Date.now()).toISOString() })

  await first.reload(); await openPersonalSettings(first)
  await first.setViewportSize({ width: 390, height: 844 })
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  await first.getByRole('button', { name: new RegExp(beans[0].name) }).click()
  if (baskets.length > 1) {
    // Earlier scenarios add baskets for Alex. Recommendations are scoped to Sam's basket here.
    await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
    const suggestedBasket = baskets.find(item => item.id === feedbackShot.basket_id)
    if (suggestedBasket) {
      const option = first.locator('.basket-picker').getByRole('button', { name: new RegExp(suggestedBasket.name) })
      if (!await option.isVisible()) await first.locator('.basket-more > summary').click()
      await option.click()
    }
  }
  await first.getByRole('button', { name: 'Schritt 3: Profil', exact: true }).click()
  await first.locator('.profile-options').getByRole('button', { name: /Gemeinsamer Flow/ }).click()
  assert.equal(await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3')
  assert.equal(await first.locator('.dial-recommendation').count(), 1)
  assert.ok((await first.locator('.dial-advice').textContent()).includes('Sam'))
  for (const [kind, direction] of [['coarser', '1'], ['finer', '-1']]) {
    feedbackShot.grind_advice = kind; feedbackShot.grind_target = null
    await first.reload(); await openPersonalSettings(first)
    await first.locator('.dial-advice-direction[data-direction="' + direction + '"]').waitFor()
    assert.equal(await first.locator('.dial-recommendation').count(), 0)
    const arrow = first.locator('.dial-advice-direction > g')
    const anchor = await arrow.getAttribute('transform')
    assert.equal(anchor, 'rotate(44 50 50)', 'Direction arrow starts at the previous grind of 3')
    const pointer = first.locator('.dial-pointer line')
    const pointerBefore = await pointer.getAttribute('transform')
    await first.getByRole('button', { name: 'Mahlgrad erhöhen', exact: true }).click()
    assert.equal(await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3.1')
    assert.equal(await arrow.getAttribute('transform'), anchor, 'Recommendation stays fixed while the chosen grind changes')
    assert.notEqual(await pointer.getAttribute('transform'), pointerBefore, 'Current grind pointer still moves')
    await first.getByRole('button', { name: 'Mahlgrad verringern', exact: true }).click()
    assert.equal(await arrow.getAttribute('transform'), anchor)
    assert.equal(await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3')
    await first.screenshot({ path: 'tests/mobile-direction-' + kind + '.png', animations: 'disabled' })
  }
  feedbackShot.grind_advice = 'exact'; feedbackShot.grind_target = 3.2
  await first.reload(); await openPersonalSettings(first)
  await first.locator('.dial-recommendation').waitFor()
  await first.screenshot({ path: 'tests/mobile-grind-advice.png', animations: 'disabled' })
  await first.getByRole('button', { name: 'Schritt 1: Bohne', exact: true }).click()
  await first.getByRole('button', { name: /Feedback Bohne B/ }).click()
  await first.getByRole('button', { name: 'Schritt 4: Mahlgrad', exact: true }).click()
  assert.equal(await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '5')
  assert.equal(await first.locator('.dial-advice').count(), 0)
  await first.getByRole('button', { name: 'Schritt 1: Bohne', exact: true }).click()
  await first.getByRole('button', { name: new RegExp(beans[0].name) }).click()
  await first.getByRole('button', { name: 'Schritt 4: Mahlgrad', exact: true }).click()
  assert.equal(await first.getByRole('slider', { name: 'Mahlgrad', exact: true }).getAttribute('aria-valuenow'), '3')
  await first.getByRole('button', { name: /Schritt .*: Ergebnis/ }).click()
  assert.equal(await first.getByLabel('Notiz', { exact: true }).inputValue(), '')
  assert.equal(await first.getByRole('radio', { name: 'Keine Empfehlung', exact: true }).isChecked(), true)
  // Real touch dragging adjusts the roller without scrolling the surrounding form.
  const outputRoller = first.getByRole('slider', { name: 'Output', exact: true })
  await outputRoller.scrollIntoViewIfNeeded()
  await settleHeader(first)
  const outputBefore = Number(await outputRoller.getAttribute('aria-valuenow'))
  const fieldScroll = await first.locator('.wizard-fields').evaluate(el => el.scrollTop)
  const rollerBox = await outputRoller.boundingBox()
  const rollerTouch = await mobile.newCDPSession(first)
  const touchX = rollerBox.x + rollerBox.width / 2, touchY = rollerBox.y + rollerBox.height / 2
  await rollerTouch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touchX, y: touchY }] })
  for (let i = 1; i <= 8; i++) await rollerTouch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touchX, y: touchY - i * 6 }] })
  await rollerTouch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  assert.equal(Number(await outputRoller.getAttribute('aria-valuenow')), outputBefore + 1)
  assert.equal(await first.locator('.wizard-fields').evaluate(el => el.scrollTop), fieldScroll)
  await first.getByRole('radio', { name: 'Konkreter Wert', exact: true }).check()
  await first.locator('.shot-feedback').scrollIntoViewIfNeeded()
  await settleHeader(first)
  await first.screenshot({ path: 'tests/mobile-feedback.png', animations: 'disabled' })
  for (const [width, height] of [[320, 568], [390, 844], [1024, 768]]) {
    await first.setViewportSize({ width, height })
    assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.ok((await first.locator('.wizard-actions').boundingBox()).y < height, 'Save stays accessible')
  }
  await first.setViewportSize({ width: 390, height: 844 })
  await first.getByRole('radio', { name: 'Keine Empfehlung', exact: true }).check()
  await first.getByRole('button', { name: 'Bezug speichern', exact: true }).click()
  await first.locator('.brew-hero').waitFor()
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  await first.getByRole('button', { name: new RegExp(beans[0].name) }).click()
  await first.getByRole('button', { name: 'Schritt 4: Mahlgrad', exact: true }).click()
  assert.equal(await first.locator('.dial-advice').count(), 0, 'A new shot without advice expires the previous recommendation')
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)

  // Editing the historical shot retains its flow snapshot after the profile changes.
  profiles.find(p => p.name === 'Gemeinsamer Flow').flow_based = false
  await second.reload(); await openPersonalSettings(second)
  const feedbackCard = second.locator('.history-entry').filter({ hasText: 'Süß und rund' })
  await feedbackCard.getByLabel('Druck: 9-6', { exact: true }).waitFor()
  assert.equal(await feedbackCard.getByText('Flow-based', { exact: true }).count(), 0)
  await feedbackCard.locator('.entry-copy').click()
  await second.getByRole('dialog').getByText('Druck: 9-6', { exact: true }).waitFor()
  await second.getByRole('dialog').getByRole('button', { name: 'Bearbeiten', exact: true }).click()
  await second.getByRole('button', { name: /Schritt .*: Ergebnis/ }).click()
  assert.equal(await pressureField.inputValue(), '9-6')
  await second.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(second)

  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  const memberGroup = first.locator('.settings-group').filter({ has: first.locator('summary strong', { hasText: 'Mitglieder' }) })
  await memberGroup.locator(':scope > summary').click()
  first.once('dialog', dialog => dialog.accept())
  await memberGroup.getByRole('button', { name: 'Zum Admin ernennen', exact: true }).click()
  await memberGroup.getByRole('button', { name: 'Zum Admin ernennen', exact: true }).waitFor({ state: 'hidden' })
  await second.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(second)
  await second.getByText('Raum teilen', { exact: true }).waitFor({ timeout: 25000 })
  // Consumption and archival keep history intact and work on a narrow screen.
  await first.setViewportSize({ width: 390, height: 844 })
  const profilesGroup = first.locator('.settings-group').filter({ has: first.locator('summary strong', { hasText: 'Bezugsprofile' }) })
  await profilesGroup.locator(':scope > summary').click()
  await profilesGroup.locator('.profile-admin-list').evaluate(el => el.scrollIntoView({ block: 'center' }))
  await settleHeader(first)
  const profileRow = profilesGroup.locator('.profile-admin-list > li').filter({ hasText: 'Gemeinsamer Flow' }).first()
  const aligned = await profileRow.evaluate(row => {
    const flow = row.querySelector('.profile-flow-toggle').getBoundingClientRect()
    const actions = row.querySelector('.actions').getBoundingClientRect()
    return Math.abs(flow.y + flow.height / 2 - actions.y - actions.height / 2) < 2 && row.getBoundingClientRect().right <= innerWidth
  })
  assert.ok(aligned, 'Flow switch and archive action share a row on mobile')
  await first.screenshot({ path: 'tests/mobile-profile-row.png', animations: 'disabled' })
  await first.getByRole('button', { name: 'Verlauf', exact: true }).click()
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  assert.equal(await first.locator('.consumption').count(), 0, 'History no longer contains consumption statistics')
  await first.getByRole('button', { name: 'Bohnen', exact: true }).click()
  await first.getByRole('button', { name: 'Verbrauch', exact: true }).click()
  const stats = first.locator('.consumption')
  await stats.locator('.consumption-bean').first().waitFor()
  assert.ok((await stats.locator('.consumption-person').allTextContents()).some(text => text.startsWith('Sam')), 'Consumption includes other room members')
  const totalToggle = stats.locator('.consumption-total-toggle')
  await totalToggle.click()
  assert.equal(await totalToggle.getAttribute('aria-expanded'), 'true')
  assert.ok(await stats.locator('.consumption-total-people').isVisible())
  assert.ok(await stats.locator('.consumption-total-people .consumption-person').count() > 0)
  await totalToggle.click()
  assert.ok(await stats.locator('.consumption-total-people').isHidden())
  const totalBefore = await stats.locator('.consumption-total').textContent()
  assert.ok(await stats.locator('.consumption-bar i').count() > 0, 'Consumption shows stacked person bars')
  await stats.getByRole('button', { name: '7 Tage', exact: true }).click()
  assert.equal(await stats.getByRole('button', { name: '7 Tage', exact: true }).getAttribute('aria-pressed'), 'true')
  await stats.getByRole('button', { name: 'Gesamt', exact: true }).click()
  await first.screenshot({ path: 'tests/mobile-consumption.png', animations: 'disabled' })
  await first.getByRole('button', { name: 'Meine Bohnen', exact: true }).click()
  const beanCard = first.locator('.bean-card').filter({ hasText: beans[0].name })
  await beanCard.locator('..').locator('..').press('ArrowRight')
  await first.locator('.archived-beans > summary').waitFor()
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  assert.equal(await first.getByRole('button', { name: new RegExp(beans[0].name) }).count(), 0, 'Archived bean is not offered for a fresh shot')
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Verbrauch', exact: true }).click()
  assert.equal(await first.locator('.consumption-total').textContent(), totalBefore, 'Archiving preserves all consumption')
  await first.getByRole('button', { name: 'Meine Bohnen', exact: true }).click()
  await first.locator('.archived-beans > summary').click()
  await beanCard.locator('..').locator('..').press('ArrowRight')
  await first.locator('.archived-beans').waitFor({ state: 'hidden' })
  await first.getByRole('button', { name: '＋ Bohne', exact: true }).click()
  await first.getByLabel('Kaffeesorte', { exact: true }).fill('Packungstest')
  await first.getByLabel('Erste Packung erfassen', { exact: true }).check()
  await first.getByLabel('Geöffnet am', { exact: true }).fill('2026-01-01T12:00:00')
  await first.getByRole('button', { name: 'Bohne speichern', exact: true }).click()
  const packBean = first.locator('.bean-card').filter({ hasText: 'Packungstest' })
  await packBean.getByText('Noch ca. 250 g', { exact: true }).waitFor()
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  await first.getByRole('button', { name: /Packungstest/ }).click()
  await first.getByRole('button', { name: 'Schritt 5: Ergebnis', exact: true }).click()
  await mobile.setOffline(true)
  await first.getByRole('button', { name: /Bezug speichern/ }).click()
  await first.getByRole('button', { name: 'Bohnen', exact: true }).click()
  const newPack = packages.find(p => p.bean_id === beans.find(b => b.name === 'Packungstest').id)
  assert.equal(await packBean.getByRole('button', { name: '+ Packung', exact: true }).isDisabled(), true)
  assert.ok(!(await packBean.locator('.package-stock').textContent()).includes('Noch ca. 250 g'), 'Queued dose is deducted offline')
  await mobile.setOffline(false)
  await first.waitForFunction(() => !document.querySelector('.offline'))
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Bohnen', exact: true }).click()
  const packageShot = shots.find(s => s.package_id === newPack.id)
  assert.ok(packageShot, 'Shot preserves package assignment through offline sync')
  await packBean.getByRole('button', { name: '+ Packung', exact: true }).click()
  await first.getByRole('button', { name: '500 g', exact: true }).click()
  await first.getByRole('radio', { name: /Rest übernehmen/ }).check()
  await first.getByRole('button', { name: 'Packung öffnen', exact: true }).click()
  await first.locator('.package-form').waitFor({ state: 'hidden' })
  const nextPack = packages.find(p => p.bean_id === newPack.bean_id && !p.closed_at)
  assert.equal(nextPack.carried_in, 250 - packageShot.dose)
  assert.equal(newPack.close_reason, 'carried')
  await packBean.getByLabel('Packungsaktionen', { exact: true }).click()
  await packBean.getByRole('button', { name: 'Bestand korrigieren', exact: true }).click()
  await first.getByLabel('Gemessener Restbestand (g)', { exact: true }).fill('700')
  await first.getByLabel('Grund', { exact: true }).fill('Nachgewogen')
  await first.getByRole('button', { name: 'Bestand speichern', exact: true }).click()
  await packBean.getByText('Noch ca. 700 g', { exact: true }).waitFor()
  await packBean.getByLabel('Packungsaktionen', { exact: true }).click()
  await packBean.getByRole('button', { name: 'Packung bearbeiten', exact: true }).click()
  await first.getByLabel('Packungsmenge (g)', { exact: true }).fill('600')
  await first.getByRole('radio', { name: 'Nein, bisherige Zuordnung behalten', exact: true }).check()
  await first.getByRole('button', { name: 'Änderungen speichern', exact: true }).click()
  await packBean.getByText('Noch ca. 800 g', { exact: true }).waitFor()
  await packBean.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await settleHeader(first)
  await first.screenshot({ path: 'tests/mobile-package-stock.png', animations: 'disabled' })
  await first.getByRole('button', { name: 'Verbrauch', exact: true }).click()
  await first.getByLabel('Packung', { exact: true }).selectOption(newPack.id)
  await first.getByText('Abgeschlossene Packung', { exact: true }).waitFor()
  assert.ok((await first.locator('.package-history').textContent()).includes('in die nächste Packung übernommen'))
  await first.locator('.package-history').getByRole('button', { name: 'Packung bearbeiten', exact: true }).click()
  await first.getByLabel('Packungsmenge (g)', { exact: true }).fill('300')
  await first.getByLabel('Geöffnet am', { exact: true }).fill('2025-12-31T12:00:00')
  await first.getByRole('radio', { name: 'Nein, bisherige Zuordnung behalten', exact: true }).check()
  await first.getByRole('button', { name: 'Änderungen speichern', exact: true }).click()
  await first.locator('.package-form').waitFor({ state: 'hidden' })
  assert.equal(newPack.quantity, 300)
  assert.ok(newPack.opened_at.startsWith('2025-12-31'))
  assert.equal(nextPack.carried_in, 250 - packageShot.dose, 'Editing keeps recorded carry-over unchanged')
  await first.getByRole('button', { name: 'Meine Bohnen', exact: true }).click()
  await packBean.getByRole('button', { name: '+ Packung', exact: true }).click()
  await first.getByRole('button', { name: 'Packung öffnen', exact: true }).click()
  await first.locator('.package-form').waitFor({ state: 'hidden' })
  assert.equal(packages.find(p => p.bean_id === newPack.bean_id && !p.closed_at).carried_in, 0)
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  const flowGroup = first.locator('.settings-group').filter({ has: first.locator('summary strong', { hasText: 'Bezugsprofile' }) })
  await flowGroup.locator(':scope > summary').click()
  const flowButton = flowGroup.getByRole('switch', { name: 'Gemeinsamer Flow Flow-based', exact: true })
  const wasPressed = await flowButton.getAttribute('aria-checked')
  await flowButton.click()
  await first.waitForFunction(({ was }) => document.querySelector('[aria-label="Gemeinsamer Flow Flow-based"]')?.getAttribute('aria-checked') !== was, { was: wasPressed })
  assert.equal(await flowGroup.locator('.profile-flow input').count(), 0)
  await flowGroup.locator('.profile-admin-list').evaluate(el => el.scrollIntoView({ block: 'center' }))
  await settleHeader(first)
  await first.screenshot({ path: 'tests/mobile-profile-toggle.png', animations: 'disabled' })
  await first.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await first.screenshot({ path: 'tests/mobile-profile-toggle-dark.png', animations: 'disabled' })
  await first.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await first.getByRole('button', { name: 'Bohnen', exact: true }).click()
  const historyBeanCard = first.locator('.bean-card').filter({ hasText: beans[0].name })
  await historyBeanCard.getByRole('button', { name: '+ Packung', exact: true }).click()
  await first.getByLabel('Geöffnet am', { exact: true }).fill('2026-01-01T12:00:00')
  await first.getByRole('group', { name: 'Bisherige Bezüge einbeziehen?', exact: true }).waitFor()
  await first.getByRole('radio', { name: 'Ja, dieser Packung zuordnen', exact: true }).check()
  await first.getByRole('button', { name: 'Packung öffnen', exact: true }).click()
  await first.locator('.package-form').waitFor({ state: 'hidden' })
  const historicalPack = packages.find(p => p.bean_id === beans[0].id && !p.closed_at)
  assert.ok(shots.filter(s => s.package_id === historicalPack.id).length > 0)
  assert.ok(shots.some(s => s.package_id === historicalPack.id && s.author_id === accounts['sam@example.test'].id), 'Opt-in includes other room members')
  const unassigned = { ...shots.find(s => s.bean_id === beans[0].id), id: crypto.randomUUID(), package_id: null, brewed_at: new Date(Date.now()-60000).toISOString(), version: 1 }
  shots.push(unassigned)
  await first.reload(); await openPersonalSettings(first)
  await first.getByRole('button', { name: 'Bohnen', exact: true }).click()
  await historyBeanCard.getByLabel('Packungsaktionen', { exact: true }).click()
  await historyBeanCard.getByRole('button', { name: 'Packung bearbeiten', exact: true }).click()
  await first.getByRole('group', { name: 'Bisherige Bezüge einbeziehen?', exact: true }).waitFor()
  await first.getByRole('radio', { name: 'Ja, dieser Packung zuordnen', exact: true }).check()
  await first.getByRole('button', { name: 'Änderungen speichern', exact: true }).click()
  await first.locator('.package-form').waitFor({ state: 'hidden' })
  assert.equal(unassigned.package_id,historicalPack.id,'Existing pack includes history without a date edit')
  await historyBeanCard.getByLabel('Packungsaktionen', { exact: true }).click()
  first.once('dialog',dialog=>dialog.dismiss())
  await historyBeanCard.getByRole('button', { name: 'Packung löschen', exact: true }).click()
  assert.ok(packages.includes(historicalPack),'Cancelling deletion preserves pack')
  const totalShotsBefore=shots.length
  await historyBeanCard.getByLabel('Packungsaktionen', { exact: true }).click()
  first.once('dialog',dialog=>dialog.accept())
  await historyBeanCard.getByRole('button', { name: 'Packung löschen', exact: true }).click()
  await historyBeanCard.locator('.package-stock').waitFor({ state: 'hidden' })
  assert.equal(unassigned.package_id,null)
  assert.equal(shots.length,totalShotsBefore,'Deleting a pack preserves shots')
  await first.getByRole('button', { name: 'Verbrauch', exact: true }).click()
  await first.getByLabel('Packung', { exact: true }).selectOption(newPack.id)
  first.once('dialog',dialog=>dialog.accept())
  await first.locator('.package-history').getByRole('button', { name: 'Packung löschen', exact: true }).click()
  await first.locator('.package-history').waitFor({ state: 'hidden' })
  assert.equal(await first.getByLabel('Packung', { exact: true }).inputValue(),'')
  // Whole result units by default; precision is a persistent device preference.
  async function openResultForPrecision() {
    await first.getByRole('button', { name: 'Start', exact: true }).click()
    await first.locator('.quick-brew').click()
    await first.locator('.shot-form').waitFor()
    for (let step = 0; step < 4; step++) await first.getByRole('button', { name: 'Weiter →' }).click()
  }
  async function cancelPrecisionShot() {
    await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  }
  for (const decimals of [false, true, false]) {
    await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
    const preference = first.getByLabel('Nachkommastellen für Output und Laufzeit', { exact: true })
    if ((await preference.getAttribute('aria-checked')) !== String(decimals)) await preference.click()
    await first.reload(); await openPersonalSettings(first)
    assert.equal(await preference.getAttribute('aria-checked'), String(decimals))
    await openResultForPrecision()
    for (const label of ['Output', 'Laufzeit']) {
      const slider = first.getByRole('slider', { name: label, exact: true })
      const before = Number(await slider.getAttribute('aria-valuenow'))
      if (!decimals) assert.equal(before, Math.round(before))
      await first.getByRole('button', { name: label + ' erhöhen', exact: true }).click()
      assert.ok(Math.abs(Number(await slider.getAttribute('aria-valuenow')) - before - (decimals ? 0.1 : 1)) < 1e-8)
    }
    await cancelPrecisionShot()
  }
  await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  assert.equal(await first.getByRole('button', { name: 'Klassisch', exact: true }).getAttribute('aria-pressed'), 'true')
  await first.setViewportSize({ width: 1280, height: 844 })
  await first.locator('.quick-brew').click()
  await first.locator('.shot-form').waitFor()
  assert.equal(await first.locator('.step-icon:visible').count(), 5)
  assert.equal(await first.locator('.step-track button').first().evaluate(el => getComputedStyle(el, '::before').content), 'none')
  const classicSteps = await first.locator('.step-track').boundingBox()
  const classicFields = await first.locator('.wizard-fields').boundingBox()
  assert.ok(classicSteps.height > classicSteps.width && classicSteps.x + classicSteps.width <= classicFields.x, 'Classic has the shared desktop step rail')
  await first.screenshot({ path: 'tests/classic-step-rail.png', animations: 'disabled' })
  await first.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(first)
  await first.setViewportSize({ width: 390, height: 844 })

  await first.getByRole('button', { name: 'Glas', exact: true }).click()
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await first.locator('html').getAttribute('data-design'), 'glass')
  assert.equal(await first.getByRole('button', { name: 'Glas', exact: true }).getAttribute('aria-pressed'), 'true')
  if (baskets.length === 1) { baskets.push({ ...basket, id: 'glass-extra-basket', name: 'Präzisionssieb', capacity: 20 }); await first.reload(); await openPersonalSettings(first) }
  for (const mode of ['Hell', 'Dunkel']) {
    await first.getByRole('button', { name: mode, exact: true }).click()
    assert.equal(await first.locator('#root').evaluate(el => getComputedStyle(el).overflowY), 'auto')
    assert.equal(await first.locator('.room-content').evaluate(el => getComputedStyle(el).overflowY), 'visible')
    if (mode === 'Dunkel') {
      const glassProfiles = first.locator('.settings-group').filter({ has: first.locator('summary strong', { hasText: 'Bezugsprofile' }) })
      await glassProfiles.locator(':scope > summary').click()
      const activeFlow = glassProfiles.locator('.profile-flow-toggle[aria-checked="true"]').first()
      await activeFlow.scrollIntoViewIfNeeded()
  await settleHeader(first)
      const contrast = await activeFlow.evaluate(el => {
        const style = getComputedStyle(el)
        const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
        const fg = luminance(style.color), bg = luminance(style.backgroundColor)
        return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05)
      })
      assert.ok(contrast >= 4.5, 'Active flow toggle has readable contrast in dark glass')
      await first.screenshot({ path: 'tests/glass-flow-active-dark.png', animations: 'disabled' })
    }
    await first.screenshot({ path: 'tests/glass-settings-' + mode + '.png', fullPage: true, animations: 'disabled' })
    await first.getByRole('button', { name: 'Start', exact: true }).click()
    await first.screenshot({ path: 'tests/glass-home-' + mode + '.png', animations: 'disabled' })
    await first.setViewportSize({ width: 1280, height: 844 })
    const homeWorkspace = await first.locator('.workspace').boundingBox()
    await first.locator('.quick-brew').click()
    await first.locator('.shot-form').waitFor()
    const brewWorkspace = await first.locator('.workspace').boundingBox()
    const glassSteps = await first.locator('.step-track').boundingBox()
    const glassFields = await first.locator('.wizard-fields').boundingBox()
    assert.ok(glassSteps.height > glassSteps.width && glassSteps.x + glassSteps.width <= glassFields.x, 'Glass has the shared desktop step rail')

    assert.ok(Math.abs(homeWorkspace.x - brewWorkspace.x) < 1 && Math.abs(homeWorkspace.width - brewWorkspace.width) < 1, 'Desktop brew uses the home workspace width')
    const brewNav = first.getByRole('navigation', { name: 'Hauptnavigation' })
    assert.equal(await brewNav.isVisible(), true)
    const railBox = await brewNav.boundingBox()
    assert.ok(railBox.x + railBox.width < brewWorkspace.x, 'Rail remains beside the brew form')
    await brewNav.getByRole('button', { name: 'Verlauf', exact: true }).click()
    await first.getByRole('heading', { name: 'Verlauf', exact: true }).waitFor()
    await first.goBack()
    await first.locator('.shot-form').waitFor()
    const selectedCoffee = first.locator('.shot-form[data-step="0"] .bean-picture-card[aria-pressed="true"]')
    assert.equal(await selectedCoffee.locator('.selection-tick').isVisible(), false)
    assert.equal(await selectedCoffee.locator('.bean-card-tick').isVisible(), true)
    await first.waitForFunction(() => getComputedStyle(document.querySelector('.shot-form[data-step="0"] .bean-picture-card[aria-pressed="true"] .bean-picture')).borderTopColor === 'rgba(0, 0, 0, 0)')
    const selectedBox = await selectedCoffee.boundingBox()
    const tickBox = await selectedCoffee.locator('.bean-card-tick').boundingBox()
    assert.ok(tickBox.x > selectedBox.x + selectedBox.width / 2)
    await first.screenshot({ path: 'tests/desktop-bean-selection-' + mode + '.png', animations: 'disabled' })
    for (const width of [320, 390]) {
      await first.setViewportSize({ width, height: 844 })
      assert.equal(await selectedCoffee.locator('.selection-tick').isVisible(), false)
      assert.equal(await selectedCoffee.locator('.bean-card-tick').isVisible(), true)
      assert.equal(await first.locator('.bottom-nav').isVisible(), false, 'Mobile wizard keeps its focused layout')
      assert.equal(await first.locator('.step-icon:visible').count(), 5)
      assert.equal(await first.locator('.step-track button').first().evaluate(el => getComputedStyle(el, '::before').content), 'none')
      assert.ok((await first.locator('.step-track button').first().boundingBox()).height >= 44)
      const card = await selectedCoffee.boundingBox()
      const tick = await selectedCoffee.locator('.bean-card-tick').boundingBox()
      const name = await selectedCoffee.locator('strong').boundingBox()
      assert.ok(tick.x > card.x + card.width / 2 && tick.x + tick.width <= card.x + card.width)
      assert.equal(await first.locator('.recent-beans').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 3)
      const photo = await selectedCoffee.locator(".bean-picture").boundingBox()
      assert.ok(name.y >= photo.y + photo.height)
      assert.equal(await first.locator("#shot-title").evaluate(el => getComputedStyle(el).outlineStyle), "none")
      assert.ok(card.x >= 0 && card.x + card.width <= width)
      await first.screenshot({ path: 'tests/mobile-bean-selection-' + width + '-' + mode + '.png', animations: 'disabled' })
    }

    await first.setViewportSize({ width: 390, height: 844 })
    await first.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
    const basketCard = first.locator('.basket-picker .bean-picture-card').first()
    assert.ok((await basketCard.boundingBox()).height >= 88)
    const bloomDial = first.getByRole('slider', { name: 'Dosis', exact: true })
    const bloomBefore = Number(await bloomDial.getAttribute('aria-valuenow'))
    const auraBefore = await first.locator('.basket-coffee').getAttribute('height')
    await bloomDial.press('ArrowUp')
    assert.notEqual(await first.locator('.basket-coffee').getAttribute('height'), auraBefore)
    assert.equal(await bloomDial.getAttribute('aria-orientation'), 'vertical')
    assert.ok(Math.abs(Number(await bloomDial.getAttribute('aria-valuenow')) - bloomBefore - 0.5) < 1e-8)
    await bloomDial.press('ArrowDown')
    assert.equal(await first.locator('.bloom-art').count(), 0)
    assert.equal(await first.locator('.dose-basket').isVisible(), true)
    await first.setViewportSize({ width: 320, height: 568 })
    assert.ok((await first.locator('.wizard-actions').boundingBox()).y < 568)
    assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await first.screenshot({ path: 'tests/glass-dose-small-' + mode + '.png', animations: 'disabled' })
    await first.setViewportSize({ width: 390, height: 844 })
    await first.screenshot({ path: 'tests/glass-dose-' + mode + '.png', animations: 'disabled' })
    await cancelPrecisionShot()
    await first.getByRole('button', { name: 'Verlauf', exact: true }).click()
    for (const width of [390, 1280]) {
      await first.setViewportSize({ width, height: 844 })
      const headerBounds = await first.locator('.top-inner').boundingBox()
      const workspaceBounds = await first.locator('.workspace').boundingBox()
      assert.ok(Math.abs(headerBounds.x - workspaceBounds.x) < 1 && Math.abs(headerBounds.width - workspaceBounds.width) < 1, 'Header aligns with workspace')
      const search = await first.locator('.history-search-row').boundingBox()
      const filteredContent = await first.locator('.history-entry, .history-entry button').evaluateAll(elements =>
        elements.filter(el => getComputedStyle(el).backdropFilter !== 'none').length)
      assert.equal(filteredContent, 0, 'Repeated history cards and their buttons do not run backdrop filters')
      const status = await first.locator('.history-filter-status').boundingBox()
      assert.ok(status.y - search.y - search.height >= 9, 'History count has breathing room')
      assert.ok(await first.locator('.history-filter-status').evaluate(el => parseFloat(getComputedStyle(el).paddingLeft)) >= 10)
      if (width === 1280) {
        const top = await first.locator('.top').boundingBox()
        const nav = await first.locator('.bottom-nav').boundingBox()
        assert.ok(nav.y > top.y + top.height + 10, 'Desktop glass surfaces are separated')
        assert.equal(nav.x, top.x)
      }
      assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await first.screenshot({ path: 'tests/glass-history-' + mode + '-' + width + '.png', animations: 'disabled' })
    }
    await first.setViewportSize({ width: 390, height: 844 })
    await openResultForPrecision()
    for (const width of [320, 390, 1024]) {
      await first.setViewportSize({ width, height: 844 })
      assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      assert.ok((await first.locator('.wizard-actions').boundingBox()).y < 844)
      const headingBounds = await first.locator('.top-inner').boundingBox()
      const formBounds = await first.locator('.workspace').boundingBox()
      assert.ok(Math.abs(headingBounds.x - formBounds.x) < 1 && Math.abs(headingBounds.width - formBounds.width) < 1, 'Wizard header aligns with workspace')
    }
    await first.setViewportSize({ width: 390, height: 844 })
    await first.screenshot({ path: 'tests/glass-result-' + mode + '.png', animations: 'disabled' })
    await cancelPrecisionShot()
    await first.getByRole('button', { name: 'Bohnen', exact: true }).click()
    await first.screenshot({ path: 'tests/glass-beans-' + mode + '.png', animations: 'disabled' })
    await first.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  }
  await mobile.setOffline(true)
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await first.locator('html').getAttribute('data-design'), 'glass')
  await first.getByRole('button', { name: 'Klassisch', exact: true }).click()
  assert.equal(await first.locator('html').getAttribute('data-design'), 'classic')
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await first.getByRole('button', { name: 'Klassisch', exact: true }).getAttribute('aria-pressed'), 'true')
  await mobile.setOffline(false)
  const hoverContext = await browser.newContext()
  const hoverPage = await hoverContext.newPage()
  await login(hoverPage, 'sam@example.test')
  await hoverPage.getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(hoverPage)
  await hoverPage.getByRole('button', { name: 'Glas', exact: true }).click()
  await hoverPage.getByRole('button', { name: 'Start', exact: true }).click()
  await checkQuietHero(hoverPage)
  await hoverPage.screenshot({ path: 'tests/glass-hover.png', animations: 'disabled' })
  const navHover = hoverPage.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Verlauf', exact: true })
  await navHover.hover()
  await hoverPage.waitForFunction(() => document.querySelector('.bottom-nav button[data-glass-hover]'))
  assert.notEqual(await navHover.evaluate(el => getComputedStyle(el).backgroundImage), 'none')
  await hoverPage.locator('.quick-brew').click()
  await hoverPage.locator('.shot-form').waitFor()
  await hoverPage.getByRole('button', { name: 'Schritt 2: Kaffeemenge', exact: true }).click()
  await hoverPage.getByRole('button', { name: 'Dosis erhöhen', exact: true }).hover()
  await hoverPage.waitForFunction(() => document.querySelector('button[aria-label="Dosis erhöhen"][data-glass-hover]'))
  await hoverPage.getByRole('slider', { name: 'Dosis', exact: true }).hover()
  await hoverPage.waitForFunction(() => !document.querySelector('[data-glass-hover]'))
  await hoverPage.getByRole('button', { name: 'Schritt 5: Ergebnis', exact: true }).click()
  const animatedRoller = hoverPage.getByRole('slider', { name: 'Output', exact: true })
  await animatedRoller.press('ArrowUp')
  await animatedRoller.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
  const heldFace = await animatedRoller.locator('.roller-face').nth(2).elementHandle()
  const heldText = await heldFace.textContent()
  const rollerRect = await animatedRoller.boundingBox()
  const rx = rollerRect.x + rollerRect.width / 2, ry = rollerRect.y + rollerRect.height / 2
  await hoverPage.mouse.move(rx, ry)
  await hoverPage.mouse.down()
  await hoverPage.mouse.move(rx, ry - 10)
  assert.equal(await heldFace.evaluate(el => getComputedStyle(el).transitionDuration), '0s')
  const angleOne = await heldFace.evaluate(el => Number(el.style.transform.match(/rotateX\(([-.\d]+)/)[1]))
  await hoverPage.mouse.move(rx, ry - 36)
  const angleTwo = await heldFace.evaluate(el => Number(el.style.transform.match(/rotateX\(([-.\d]+)/)[1]))
  assert.ok(angleTwo > angleOne && angleTwo < 40, 'Same numbered face moves continuously across a value boundary')
  assert.equal(await heldFace.textContent(), heldText)
  assert.equal(await heldFace.evaluate(el => el.isConnected), true)
  await hoverPage.mouse.up()
  await hoverPage.getByRole('button', { name: 'Abbrechen', exact: true }).hover()
  await hoverPage.waitForFunction(() => document.querySelector('button.quiet[data-glass-hover]'))
  await hoverPage.emulateMedia({ reducedMotion: 'reduce' })
  await hoverPage.waitForFunction(() => !document.querySelector('[data-glass-hover]'))
  await hoverPage.getByRole('button', { name: 'Abbrechen', exact: true }).click()
  await hoverPage.getByRole('button', { name: 'Verlauf', exact: true }).click()
  await hoverPage.emulateMedia({ reducedMotion: 'no-preference' })
  await hoverPage.locator('.history-entry[aria-label="Bezug von Sam öffnen"]').first().click()
  const overview = hoverPage.getByRole('dialog')
  await overview.waitFor()
  assert.equal(await overview.locator('.shot-dialog-photo').count(), 1)
  assert.deepEqual(await overview.locator('.shot-dialog-values dt').allTextContents(), ['Kaffeemenge', 'Output', 'Laufzeit', 'Mahlgrad', 'Profil'])
  assert.equal(await overview.locator('.shot-dialog-values dt svg').count(), 5)
  assert.equal(await overview.evaluate(el => getComputedStyle(el).animationName), 'shot-dialog-in')
  assert.ok((await overview.evaluate(el => getComputedStyle(el, '::backdrop').backdropFilter)).includes('blur'))
  const noteField = overview.getByRole('textbox', { name: 'Notiz', exact: true })
  const savedNote = await noteField.inputValue()
  const longNote = 'Ein ausführlicher Eindruck vom Bezug. '.repeat(35)
  const shotId = shots.find(s => s.author_name === 'Sam' && s.id === shots.filter(x=>x.author_name==='Sam').sort((a,b)=>Date.parse(b.brewed_at)-Date.parse(a.brewed_at))[0]?.id)?.id
  await noteField.fill(longNote)
  await hoverPage.waitForTimeout(900)
  assert.notEqual(shots.find(s=>s.id===shotId)?.note, longNote.trim(), 'Typing does not save')
  await overview.getByRole('button', { name: 'Übersicht schließen' }).click()
  await overview.waitFor({state:'hidden'})
  await hoverPage.locator('.history-entry[aria-label="Bezug von Sam öffnen"]').first().click()
  assert.equal(await noteField.inputValue(), longNote.trim(), 'Close saves the note')
  assert.equal(await overview.locator('.detail-note').count(),1)
  await noteField.fill(savedNote)
  await overview.getByRole('button', { name: 'Übersicht schließen' }).click()
  await overview.waitFor({state:'hidden'})
  await hoverPage.locator('.history-entry[aria-label="Bezug von Sam öffnen"]').first().click()

  await hoverPage.setViewportSize({ width: 390, height: 844 })
  assert.ok((await overview.boundingBox()).width <= 390)
  await hoverPage.screenshot({ path: 'tests/shot-overview.png', animations: 'disabled' })
  await hoverPage.mouse.click(3, 3)
  assert.equal(await overview.getAttribute('data-closing'), 'true')
  await overview.waitFor({ state: 'hidden' })
  await hoverContext.close()
  await openResultForPrecision()
  const extraDetails = first.locator('details').filter({ has: first.locator('summary').filter({ hasText: 'Weitere Angaben & Import' }) })
  if ((await extraDetails.getAttribute('open')) === null) await extraDetails.locator(':scope > summary').click()
  await first.waitForFunction(() => document.querySelector('details:has(input[type="datetime-local"])')?.open)
  await cancelPrecisionShot()
  await openResultForPrecision()
  assert.notEqual(await extraDetails.getAttribute('open'), null)
  await first.reload(); await openPersonalSettings(first)
  assert.notEqual(await extraDetails.getAttribute('open'), null)
  await extraDetails.locator(':scope > summary').click()
  await first.waitForFunction(() => !document.querySelector('details:has(input[type="datetime-local"])')?.open)
  await cancelPrecisionShot()
  await openResultForPrecision()
  assert.equal(await extraDetails.getAttribute('open'), null)
  const extraKey = 'espresso-diary-extra-details:' + accounts['alex@example.test'].id
  assert.equal(await first.evaluate(key => localStorage.getItem(key), extraKey), 'false')
  assert.equal(await first.evaluate(key => localStorage.getItem(key), 'espresso-diary-extra-details:' + accounts['sam@example.test'].id), null)
  await cancelPrecisionShot()


  await first.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(first)
  await first.evaluate(() => localStorage.setItem('espresso-diary-design', 'orbit'))
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await first.locator('html').getAttribute('data-design'), 'classic', 'Legacy Retro selection migrates to Classic')
  assert.equal(await first.evaluate(() => localStorage.getItem('espresso-diary-design')), 'classic')
  assert.equal(await first.getByRole('button', { name: 'Retro 98', exact: true }).count(), 0)
  await mobile.setOffline(true)
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await first.locator('html').getAttribute('data-design'), 'classic')
  await mobile.setOffline(false)
  await first.getByRole('button', { name: 'Glas', exact: true }).click()
  await first.waitForFunction(() => document.documentElement.dataset.design === 'glass')
  await first.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Start', exact: true }).click()
  await first.locator('.brew-hero').waitFor()
  await first.setViewportSize({ width: 390, height: 844 })
  console.log('Removed Retro selection migrates to Classic, persists offline, and Glass remains available.')
  const installHelp = first.getByRole('complementary', { name: 'App installieren' })
  await installHelp.locator('summary').click()
  assert.ok((await installHelp.textContent()).includes('Safari'))
  await installHelp.getByRole('button', { name: 'Bereits installiert', exact: true }).click()
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await installHelp.count(), 0)
  await first.evaluate(() => localStorage.removeItem('espresso-diary-installed'))
  await first.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }))
  await first.reload(); await openPersonalSettings(first)
  assert.equal(await installHelp.count(), 0)
  await first.waitForFunction(() => localStorage.getItem('espresso-diary-installed') === 'true')
  const androidContext = await browser.newContext({ ...devices['Pixel 7'] })
  const androidPage = await androidContext.newPage()
  await login(androidPage, 'alex@example.test')
  const androidHelp = androidPage.getByRole('complementary', { name: 'App installieren' })
  await androidHelp.locator('summary').click()
  assert.ok((await androidHelp.textContent()).includes('Chrome'))
  await androidPage.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true })
    event.prompt = async () => ({ outcome: 'dismissed' })
    window.dispatchEvent(event)
  })
  await androidHelp.getByRole('button', { name: 'Jetzt installieren' }).click()
  assert.equal(await androidHelp.isVisible(), true)
  await androidPage.evaluate(() => window.dispatchEvent(new Event('appinstalled')))
  await androidHelp.waitFor({ state: 'detached' })
  await androidPage.reload()
  assert.equal(await androidHelp.count(), 0)
  await androidContext.close()

  const preferenceContext = await browser.newContext(devices['iPhone 13'])
  const preferencePage = await preferenceContext.newPage()
  await login(preferencePage, 'alex@example.test')
  const openPreferences = async () => {
    await preferencePage.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(preferencePage)
    await preferencePage.getByRole('switch', { name: 'Schnellauswahl', exact: true }).waitFor()
  }
  const cancelPreferenceShot = async () => {
    await preferencePage.locator('.shot-form > .section-heading').getByRole('button', { name: 'Abbrechen', exact: true }).click(); await openPersonalSettings(preferencePage)
    await preferencePage.locator('.quick-brew').waitFor()
  }
  await openPreferences()
  assert.equal(await preferencePage.getByRole('switch', { name: 'Schnellauswahl', exact: true }).getAttribute('aria-checked'), 'false')
  await preferencePage.locator('.quick-brew').click()
  await preferencePage.locator('.shot-form').waitFor()
  await preferencePage.locator('.shot-form[data-step="0"] .bean-picture-card').first().click()
  assert.equal(await preferencePage.locator('.shot-form').getAttribute('data-step'), '0', 'Default bean choice waits for Weiter')
  await preferencePage.getByRole('button', { name: 'Weiter →', exact: true }).click()
  assert.equal(await preferencePage.locator('.shot-form').getAttribute('data-step'), '2')
  await preferencePage.getByRole('button', { name: 'Schritt 3: Profil', exact: true }).click()
  await preferencePage.locator('.profile-options').getByRole('button', { name: /Ohne Profil/ }).click()
  assert.equal(await preferencePage.locator('.shot-form').getAttribute('data-step'), '3', 'Default profile choice waits for Weiter')
  await preferencePage.getByRole('button', { name: 'Weiter →', exact: true }).click()
  assert.equal(await preferencePage.locator('.shot-form').getAttribute('data-step'), '1')
  await cancelPreferenceShot()
  await openPreferences()
  await preferencePage.getByRole('switch', { name: 'Schnellauswahl', exact: true }).click()
  await preferencePage.reload(); await openPersonalSettings(preferencePage)
  await preferencePage.getByRole('switch', { name: 'Schnellauswahl', exact: true }).waitFor()
  assert.equal(await preferencePage.getByRole('switch', { name: 'Schnellauswahl', exact: true }).getAttribute('aria-checked'), 'true')
  for (const offline of [false, true]) {
    await preferenceContext.setOffline(offline)
    await preferencePage.locator('.quick-brew').click()
    await preferencePage.locator('.shot-form').waitFor()
    await preferencePage.locator('.shot-form[data-step="0"] .bean-picture-card').first().click()
    await preferencePage.locator('.shot-form[data-step="2"]').waitFor()
    await preferencePage.getByRole('button', { name: 'Schritt 3: Profil', exact: true }).click()
    await preferencePage.locator('.profile-options').getByRole('button', { name: /Ohne Profil/ }).click()
    await preferencePage.locator('.shot-form[data-step="1"]').waitFor()
    await cancelPreferenceShot()
  }
  await preferenceContext.setOffline(false)
  await preferencePage.getByRole('button', { name: 'Menü', exact: true }).click()
  await preferencePage.getByRole('button', { name: /Abmelden/ }).click()
  await preferencePage.getByRole('button', { name: 'Mit Google anmelden' }).waitFor()
  // Transfer the same browser storage without the test server's same-origin OAuth service worker.
  const otherPreferenceContext = await browser.newContext({ ...devices['iPhone 13'], storageState: await preferenceContext.storageState() })
  const otherPreferencePage = await otherPreferenceContext.newPage()
  await login(otherPreferencePage, 'sam@example.test')
  await otherPreferencePage.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: 'Einstellungen', exact: true }).click(); await openPersonalSettings(otherPreferencePage)
  assert.equal(await otherPreferencePage.getByRole('switch', { name: 'Schnellauswahl', exact: true }).getAttribute('aria-checked'), 'false', 'Other account does not inherit the quick preference')
  assert.equal(await otherPreferencePage.evaluate(user => localStorage.getItem('espresso-diary-quick-navigation:' + user), accounts['alex@example.test'].id), 'true')
  await otherPreferenceContext.close()
  await preferenceContext.close()
  console.log('Personal quick navigation defaults off, requires Weiter when disabled, advances bean/profile choices online/offline when enabled, persists and is isolated per account.')
  console.log('iOS/Android installation guidance, dismissal, standalone and installation detection passed.')
  console.log('Per-user extra-details preference persists across shots and reloads.')
  console.log('Optional glass design, light/dark, mobile layouts, offline persistence and classic restore passed.')
  console.log('Whole output/time defaults and persistent optional decimals passed.')
  console.log('Existing package backfill, cancelled deletion, active and closed package deletion passed.')
  console.log('Bean package creation, offline consumption, carry-over, stock correction and package statistics passed.')
  console.log('History shortcut, pressure icon, mobile profile row, consumption and bean archival passed.')
  console.log('Shared profiles, offline feedback, recommendation markers, expiry, historical flow and admin promotion passed.')
  console.log('PWA offline reload, queued shot, two-account visibility and duplicate retry passed.')
  }
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(output, { recursive: true, force: true })
}
