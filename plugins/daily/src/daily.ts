import type {SongIdentity} from '@bilimusic/plugin-sdk'

/** A recommendation parsed from the NetEase daily-songs response. */
export type Song = {
  id: string
  title: string
  artists: string[]
  album?: string
  durationMs?: number
  cover?: string
  bvid?: string
  cid?: number | null
  matchMode?: 'automatic' | 'manual' | string
  at?: number
  videoTitle?: string
  [key: string]: unknown
}

/** A persisted NetEase-to-Bilibili binding. */
export type SongBinding = {
  bvid: string
  cid: number | null
  matchMode?: string
  at: number
}

export type StoredSnapshot = {
  day: string
  fetchedAt?: number
  songs: Song[]
}

export type StoredBindingMap = Record<string, SongBinding>

export const recommendationDay = (now = Date.now()) => new Date(now + 7_200_000).toISOString().slice(0, 10)

export const recommendationDays = (day = recommendationDay()) =>
  Array.from({length: 7}, (_, index) => new Date(Date.parse(day) - index * 86_400_000).toISOString().slice(0, 10))

function label(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 512) : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
}

export function coverThumbnailUrl(cover: unknown): string | undefined {
  const text = String(cover ?? '')
  const marker = text.search(/[?#]/)
  const base = marker === -1 ? text : text.slice(0, marker)
  if (marker !== -1 && /\s/.test(text.slice(marker + 1))) return undefined
  let path = base
  if (/^https?:\/\//i.test(path)) path = path.slice(path.indexOf('//') + 2)
  else if (path.startsWith('//')) path = path.slice(2)
  else return undefined
  const host = /^p[1-4]\.music\.126\.net\//i.exec(path)
  if (!host) return undefined
  const tail = path.slice(host[0].length)
  const separator = tail.lastIndexOf('.')
  if (separator <= 0) return undefined
  const extension = tail.slice(separator + 1).toLowerCase()
  if (!/^[\w/=.-]+$/.test(tail.slice(0, separator)) || !['jpg', 'jpeg', 'png', 'webp'].includes(extension))
    return undefined
  return `https://${path}?param=160y160`
}

function parseSong(raw: unknown): Song | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const song = raw as Record<string, unknown>
  const id = String(song.id ?? '')
  const title = label(song.name)
  if (!/^\d{1,20}$/.test(id) || !title) return undefined
  const rawArtists = song.ar ?? song.artists
  const artists = Array.isArray(rawArtists)
    ? rawArtists.map(item => label(record(item)?.name)).filter((name): name is string => Boolean(name))
    : []
  const output: Song = {id, title, artists}
  const albumName = label(record(song.al ?? song.album)?.name)
  if (albumName !== undefined) output.album = albumName
  const duration = song.dt ?? song.duration
  if (typeof duration === 'number' && Number.isSafeInteger(duration) && duration > 0) output.durationMs = duration
  const cover = label(record(song.al)?.picUrl) ?? label(record(song.album)?.picUrl)
  if (cover !== undefined) output.cover = cover
  return output
}

export function parseSongs(response: unknown): Song[] {
  const root = record(response)
  const data = record(root?.data)
  const values = data?.dailySongs ?? data?.recommend ?? root?.recommend ?? root?.dailySongs
  if (!Array.isArray(values)) throw new Error('推荐接口返回了无法读取的内容')
  const ids = new Set<string>()
  const songs: Song[] = []
  for (const raw of values) {
    const song = parseSong(raw)
    if (!song || ids.has(song.id)) continue
    ids.add(song.id)
    songs.push(song)
    if (songs.length >= 200) break
  }
  return songs
}

export function mergeBindings(songs: Song[], binding: StoredBindingMap): Song[] {
  return songs.map(song => {
    const choice = binding[song.id]
    return choice?.bvid ? {...song, ...choice} : song
  })
}

export function identity(song: Song): SongIdentity {
  const {title, artists, album, durationMs} = song
  return {title, artists, ...(album ? {album} : {}), ...(durationMs ? {durationMs} : {})}
}
