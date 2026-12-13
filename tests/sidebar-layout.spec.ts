import { describe, expect, it } from 'vitest'
import {
  SIDEBAR_LAYOUT_KEY,
  moveEntry,
  normalizeLayout,
  orderedPinned,
  parseLayout,
  serializeLayout,
} from '../src/client/sidebar/layout.ts'

describe('侧栏导航布局模型', () => {
  it('旧布局保留插件的默认位置，拖入更多后再次加载时尊重用户的选择', () => {
    const ids = ['schedules', 'plugins', 'skills']
    const previous = normalizeLayout({ pinned: ['schedules'], more: ['skills'] }, ids)
    expect(previous).toEqual({ pinned: ['plugins', 'schedules'], more: ['skills'] })

    const moved = moveEntry(previous, { id: 'plugins', zone: 'more', index: 0 })
    expect(normalizeLayout(parseLayout(serializeLayout(moved)), ids)).toEqual({
      pinned: ['schedules'], more: ['plugins', 'skills'],
    })
  })

  it('首次使用时插件默认常驻，其他普通入口收入更多', () => {
    const layout = normalizeLayout(undefined, ['plugins', 'skills', 'im', 'schedules'])
    expect(layout.pinned).toEqual(['plugins'])
    expect(layout.more).toEqual(['skills', 'im', 'schedules'])
  })

  it('同一插件入口重复时只保留常驻位置', () => {
    const layout = normalizeLayout({ pinned: ['plugins', 'skills'], more: ['plugins', 'im'] }, ['plugins', 'skills', 'im'])
    expect(layout.more).toEqual(['im'])
    expect(layout.pinned).toEqual(['plugins', 'skills'])
  })

  it('新增入口追加到更多末尾且不改动已有顺序', () => {
    const layout = normalizeLayout({ pinned: ['skills'], more: ['im'] }, ['plugins', 'skills', 'im', 'schedules'])
    expect(layout.pinned).toEqual(['plugins', 'skills'])
    expect(layout.more).toEqual(['im', 'schedules'])
  })

  it('入口消失时移除，重新出现时追加到更多', () => {
    const layout = normalizeLayout({ pinned: ['skills'], more: ['im', 'schedules'] }, ['plugins', 'skills', 'im'])
    expect(layout.pinned).toEqual(['plugins', 'skills'])
    expect(layout.more).toEqual(['im'])
  })

  it('保存的顺序优先于宿主注册顺序', () => {
    const layout = normalizeLayout({ pinned: ['im', 'plugins', 'skills'], more: [] }, ['plugins', 'skills', 'im'])
    expect(orderedPinned(layout)).toEqual(['im', 'plugins', 'skills'])
  })

  it('可以从更多拖到常驻区的指定位置', () => {
    const layout = moveEntry(
      { pinned: ['skills'], more: ['im', 'schedules'] },
      { id: 'im', zone: 'pinned', index: 0 },
    )
    expect(layout.pinned).toEqual(['im', 'skills'])
    expect(layout.more).toEqual(['schedules'])
  })

  it('可以从常驻区拖回更多', () => {
    const layout = moveEntry(
      { pinned: ['skills', 'im'], more: ['schedules'] },
      { id: 'skills', zone: 'more', index: 1 },
    )
    expect(layout.pinned).toEqual(['im'])
    expect(layout.more).toEqual(['schedules', 'skills'])
  })

  it('同一区内拖动调整顺序', () => {
    const layout = moveEntry(
      { pinned: ['a', 'b', 'c'], more: [] },
      { id: 'c', zone: 'pinned', index: 0 },
    )
    expect(layout.pinned).toEqual(['c', 'a', 'b'])
  })

  it('Claude Style 搜索保持固定，布局不记录它的位置', () => {
    const search = 'dsh-claude-style.search'
    const saved = { pinned: [search], more: ['plugins'] }
    expect(moveEntry(saved, { id: search, zone: 'more', index: 0 })).toBe(saved)
    expect(normalizeLayout(saved, [search, 'plugins'])).toEqual({ pinned: [], more: ['plugins'] })
  })

  it('未知入口不写入布局', () => {
    const layout = moveEntry(
      { pinned: ['skills'], more: [] },
      { id: 'missing', zone: 'pinned', index: 0 },
    )
    expect(layout.pinned).toEqual(['skills'])
    expect(layout.more).toEqual([])
  })

  it('落点索引超出范围时收敛到末尾', () => {
    const layout = moveEntry(
      { pinned: ['a'], more: ['b'] },
      { id: 'b', zone: 'pinned', index: 99 },
    )
    expect(layout.pinned).toEqual(['a', 'b'])
  })

  it('损坏的存储内容回退到默认布局', () => {
    expect(parseLayout('not json')).toBeUndefined()
    expect(parseLayout('{"pinned":"x"}')).toBeUndefined()
    expect(parseLayout(JSON.stringify({ pinned: ['a'], more: ['b'] }))).toEqual({ pinned: ['a'], more: ['b'] })
  })

  it('序列化后可以原样读回', () => {
    const raw = serializeLayout({ pinned: ['skills'], more: ['im'] })
    expect(parseLayout(raw)).toEqual({ pinned: ['skills'], more: ['im'] })
    expect(SIDEBAR_LAYOUT_KEY).toContain('sidebar')
  })
})

