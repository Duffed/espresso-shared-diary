import test from 'node:test'
import assert from 'node:assert/strict'
import { beanDose, recipeGrind, latestRecipeShot, adviceText, type Shot, type Grinder } from '../src/model.ts'

const grinder = { id: 'm', minimum: 0, maximum: 15, step: .1 } as Grinder
const recipe = { beanId: 'A', basketId: 'A', dose: 19, profile: 'Profil A' }
const shot = (id: string, grind: number, time: number, fields: Partial<Shot> = {}): Shot => ({
  id, bean_id: 'A', basket_id: 'A', grinder_id: 'm', profile: 'Profil A', dose: 19, grind,
  brewed_at: new Date(time).toISOString(), author_id: 'a', ...fields,
} as Shot)

test('grind history matches the bean, basket, dose, profile and grinder across authors', () => {
  const shots = [
    shot('a', 9, 1),
    shot('b', 10, 2, { author_id: 'other' }),
    shot('c', 12, 3, { profile: 'Profil B' }),
    shot('d', 8, 4, { dose: 18 }),
    shot('e', 7, 5, { basket_id: 'B' }),
    shot('f', 6, 6, { bean_id: 'B' }),
    shot('g', 4, 7, { grinder_id: 'other' }),
  ]
  assert.equal(recipeGrind(shots, recipe, grinder), 10)
  assert.equal(recipeGrind(shots, { ...recipe, profile: 'Profil B' }, grinder), 12)
  assert.equal(recipeGrind(shots, { ...recipe, dose: 18 }, grinder), 8)
  assert.equal(recipeGrind(shots, { ...recipe, basketId: 'B' }, grinder), 7)
  assert.equal(recipeGrind(shots, { ...recipe, beanId: 'B' }, grinder), 6)
  assert.equal(recipeGrind(shots, recipe, { ...grinder, id: 'other' }), 4)
  assert.equal(recipeGrind(shots, { ...recipe, basketId: '' }, grinder), 0)
  assert.equal(recipeGrind(shots, recipe, { ...grinder, maximum: 2 }), 0)
})

test('the newest exact recipe decides the advice, with stable order for equal timestamps', () => {
  const shots = [
    shot('b', 3, 1, { grind_advice: 'coarser' }),
    shot('a', 3, 1),
    shot('c', 3, 2, { profile: 'Profil B', grind_advice: 'finer' }),
  ]
  assert.equal(latestRecipeShot(shots, recipe, grinder.id)?.id, 'a')
  assert.equal(adviceText(latestRecipeShot(shots, recipe, grinder.id)!), '')
  assert.equal(adviceText({ grind_advice: 'exact', grind_target: 3.2 }), '3,2')
  assert.equal(adviceText({ grind_advice: 'finer' }), 'Feiner')
  assert.equal(adviceText({ grind_advice: 'coarser' }), 'Gröber')
})

test('dose follows coffee and basket across authors, with a capacity fallback', () => {
  const shots = [
    shot('a', 3, 1, { dose: 18.5 }),
    shot('b', 5, 2, { basket_id: 'B', dose: 21 }),
    shot('c', 4, 3, { bean_id: 'B', dose: 18 }),
    shot('d', 4, 4, { author_id: 'other' }),
    shot('e', 4, 5, { dose: null }),
  ]
  assert.equal(beanDose(shots, 'A', 'A'), 19)
  assert.equal(beanDose(shots, 'B', 'A'), 18)
  assert.equal(beanDose(shots, 'A', 'B'), 21)
  assert.equal(beanDose(shots, 'B', 'B', 14), 14)
  assert.equal(beanDose(shots, 'B', 'B'), 18)
  assert.equal(beanDose([...shots, { ...shots[3], id: 'aa', dose: 20 }], 'A', 'A'), 20)
})
