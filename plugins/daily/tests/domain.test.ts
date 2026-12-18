import {describe, expect, it} from 'vitest'
import {
  coverThumbnailUrl,
  identity,
  mergeBindings,
  parseSongs,
  recommendationDay,
  recommendationDays
} from '../src/daily.ts'
import {formatDuration, formatPlayCount, replacementArtistLine, songCredit} from '../src/viewState.ts'

const row = {id: 123, name: ' 一首歌 ', ar: [{name: '歌手'}], al: {name: '专辑'}, dt: 240000}
const expected = {id: '123', title: '一首歌', artists: ['歌手'], album: '专辑', durationMs: 240000}

describe('daily domain', () => {
  it('changes dates at 06:00 in Shanghai regardless of system timezone', () => {
    expect(recommendationDay(Date.parse('2026-11-28T21:59:59.999Z'))).toBe('2026-11-28')
    expect(recommendationDay(Date.parse('2026-11-28T22:00:00.000Z'))).toBe('2026-11-29')
    expect(recommendationDays('2026-11-29')).toEqual([
      '2026-11-29',
      '2026-11-28',
      '2026-11-27',
      '2026-11-26',
      '2026-11-25',
      '2026-11-24',
      '2026-11-23'
    ])
  })

  it('gives catalog response aliases identical song IDs and deduplication', () => {
    const wraps = [
      (rows: unknown[]) => ({data: {dailySongs: rows}}),
      (rows: unknown[]) => ({data: {recommend: rows}}),
      (rows: unknown[]) => ({recommend: rows}),
      (rows: unknown[]) => ({dailySongs: rows})
    ]
    for (const wrap of wraps) expect(parseSongs(wrap([null, row, row, {id: 'bad'}]))).toEqual([expected])
    expect(parseSongs({recommend: []})).toEqual([])
    expect(() => parseSongs({data: {unrelated: []}})).toThrow()
    expect(identity(expected)).toEqual({
      title: expected.title,
      artists: expected.artists,
      album: expected.album,
      durationMs: expected.durationMs
    })
  })

  it('merges previous bindings over a new snapshot and keeps optional labels', () => {
    expect(mergeBindings([expected], {123: {bvid: 'BV1example01', cid: 123, matchMode: 'manual', at: 1}})).toEqual([
      {...expected, bvid: 'BV1example01', cid: 123, matchMode: 'manual', at: 1}
    ])
    expect(
      parseSongs({
        recommend: [
          {
            id: 7,
            name: 'A',
            artists: [{name: ' X '}, {}],
            album: {name: ' B ', picUrl: '//p1.music.126.net/a.jpg'},
            duration: 0
          }
        ]
      })
    ).toEqual([{id: '7', title: 'A', artists: ['X'], album: 'B', cover: '//p1.music.126.net/a.jpg'}])
  })

  it('normalizes album cover CDN URLs within the documented grammar', () => {
    const thumb = (name: string) => `https://p1.music.126.net/${name}?param=160y160`
    expect(coverThumbnailUrl('https://p1.music.126.net/art.jpg')).toBe(thumb('art.jpg'))
    expect(coverThumbnailUrl('//p2.music.126.net/a/b=c-d.jpg')).toBe(
      'https://p2.music.126.net/a/b=c-d.jpg?param=160y160'
    )
    expect(coverThumbnailUrl('http'.toUpperCase() + '://P3.MUSIC.126.NET/Art.JPEG?param=1')).toBe(
      'https://P3.MUSIC.126.NET/Art.JPEG?param=160y160'
    )
    expect(coverThumbnailUrl('https://p4.music.126.net/x.webp#frag')).toBe(
      'https://p4.music.126.net/x.webp?param=160y160'
    )
    const insecureFtp = String.fromCharCode(102, 116, 112) + '://p1.music.126.net/art.jpg'
    for (const value of [
      'https://p5.music.126.net/art.jpg',
      'https://p1.music.126.net/art.gif',
      'https://p1.music.126.net/.jpg',
      'https://p1.music.126.net/art.jpg?a b',
      insecureFtp,
      'https:/p1.music.126.net/art.jpg',
      'p1.music.126.net/art.jpg',
      'https://user@p2.music.126.net/art.jpg',
      'https://p2.music.126.net:443/art.jpg',
      undefined,
      null
    ])
      expect(coverThumbnailUrl(value), String(value)).toBeUndefined()
  })

  it('formats credits, durations and play counts like the WebView', () => {
    expect(formatDuration(240000)).toBe('4:00')
    expect(formatDuration(3_661_000)).toBe('1:01:01')
    expect(formatDuration(0)).toBe('--:--')
    expect(formatDuration(undefined)).toBe('--:--')
    expect(formatPlayCount(128_000)).toBe('12.8万 次播放')
    expect(formatPlayCount(200_000_000)).toBe('2亿 次播放')
    expect(formatPlayCount(321)).toBe('321 次播放')
    expect(songCredit(['歌手甲', '歌手乙'], '专辑')).toBe('歌手甲 / 歌手乙 · 专辑')
    expect(songCredit([], undefined)).toBe('歌手未知')
    expect(replacementArtistLine(['歌手'], 240000)).toBe('歌手 · 4:00')
    expect(replacementArtistLine(undefined, 0)).toBe('歌手未知')
  })
})
