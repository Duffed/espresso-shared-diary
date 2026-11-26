import test from 'node:test'
import assert from 'node:assert/strict'
import { basketDose, beanGrind, latestBeanShot, adviceText, type Shot, type Grinder } from '../src/model.ts'
const grinder = { id: 'm', minimum: 0, maximum: 15, step: .1 } as Grinder
const shot = (id: string, bean: string, grind: number, time: number, author = 'a', advice: Shot['grind_advice'] = null): Shot => ({ id, bean_id: bean, grinder_id: 'm', grind, brewed_at: new Date(time).toISOString(), author_id: author, grind_advice: advice } as Shot)
test('grind follows room-wide bean and grinder history, not the last author or bean', () => {
 const shots = [shot('a', 'A', 3, 1), shot('b', 'B', 5, 2)]
 assert.equal(beanGrind(shots, 'A', grinder), 3)
 assert.equal(beanGrind(shots, 'B', grinder), 5)
 shots.push(shot('c', 'A', 4, 3, 'other'))
 assert.equal(beanGrind(shots, 'A', grinder), 4)
 assert.equal(beanGrind(shots, 'C', grinder), 0)
 assert.equal(beanGrind(shots, 'A', { ...grinder, id: 'other' }), 0)
 assert.equal(beanGrind(shots, '', grinder), 0)
 assert.equal(beanGrind(shots, 'A', { ...grinder, maximum: 2 }), 0)
})
test('only newest shot supplies advice and equal timestamps have deterministic order', () => {
 const shots = [shot('b', 'A', 3, 1, 'a', 'coarser'), shot('a', 'A', 3, 1)]
 assert.equal(latestBeanShot(shots, 'A', 'm')?.id, 'a')
 assert.equal(adviceText(latestBeanShot(shots, 'A', 'm')!), '')
 assert.equal(adviceText({ grind_advice: 'exact', grind_target: 3.2 }), '3,2')
 assert.equal(adviceText({ grind_advice: 'finer' }), 'Feiner')
 assert.equal(adviceText({ grind_advice: 'coarser' }), 'Gröber')
})

test('basket-specific grind history preserves A/B/A and no-basket isolation',()=>{const rows=[{...shot('a','A',3,1),basket_id:'A'},{...shot('b','A',5,2),basket_id:'B'}];assert.equal(beanGrind(rows,'A',grinder,'A'),3);assert.equal(beanGrind(rows,'A',grinder,'B'),5);assert.equal(beanGrind(rows,'A',grinder,''),0)})

test('dose follows basket across beans and authors with stable history and capacity fallback',()=>{
 const rows=[{...shot('a','Coffee A',3,1),basket_id:'A',dose:18.5},{...shot('b','Coffee B',5,2,'other'),basket_id:'B',dose:21},{...shot('c','Coffee B',4,3,'other'),basket_id:'A',dose:19}]
 assert.equal(basketDose(rows,'A'),19)
 assert.equal(basketDose(rows,'B'),21)
 assert.equal(basketDose(rows,'unused',14),14)
 assert.equal(basketDose(rows,'unused'),18)
 assert.equal(basketDose([...rows,{...rows[0],id:'z',dose:null,brewed_at:new Date(4).toISOString()}],'A'),19)
 assert.equal(basketDose([...rows,{...rows[2],id:'aa',dose:20}],'A'),20)
})
