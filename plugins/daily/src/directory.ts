import {PluginError} from '@bilimusic/plugin-sdk'
import type {Json, Sdk, TrackRef} from '@bilimusic/plugin-sdk'
import {coverThumbnailUrl, type Song} from './daily.ts'

type BrowseInput = {
  directory: string
  listRevision?: string
  cursor?: string
  limit?: number
}

type DirectoryRow = {
  title: string
  artists: string[]
  album?: string
  durationMs?: number
  sourceEntryId: string
  artistCredit?: string
  artworkUrls?: string[]
  playback: Json
}

function row(song: Song): DirectoryRow {
  const artists = song.artists.slice(0, 48).map(name => name.slice(0, 200))
  const credit = song.artists.join(' / ')
  const cover = coverThumbnailUrl(song.cover)
  const info: {title: string; artists: string[]; album?: string; durationMs?: number} = {
    title: song.title,
    artists,
    ...(song.album && {album: song.album}),
    ...(song.durationMs && {durationMs: song.durationMs})
  }
  const bound = Boolean(song.bvid && /^BV[a-zA-Z0-9]{10}$/.test(song.bvid))
  const playback: Json = bound
    ? {
        kind: 'source',
        source: {provider: 'bilibili', videoId: song.bvid ?? '', ...(song.cid && {partId: String(song.cid)})}
      }
    : {kind: 'match', ...info}
  return {
    ...info,
    sourceEntryId: song.id,
    ...(credit && credit.length <= 8192 && {artistCredit: credit}),
    ...(cover && {artworkUrls: [cover]}),
    playback
  }
}

/** Content-browse provider plus the snapshot registry shared by playback requests. */
export function dailyDirectory(sdk: Sdk) {
  const snapshots = new Map<string, DirectoryRow[]>()
  let revision = 0

  function remember(songs: Song[]): string {
    const key = 'daily-' + ++revision
    snapshots.set(key, songs.map(row))
    while (snapshots.size > 8) {
      const oldest = snapshots.keys().next().value
      if (oldest !== undefined) snapshots.delete(oldest)
    }
    return key
  }

  sdk.extensions.provide({id: 'songs', contract: 'bilimusic.content.browse', version: 1}, ({input}) => {
    const request = (typeof input === 'object' && input !== null ? input : {}) as unknown as BrowseInput
    const {directory, listRevision, cursor} = request
    const limit = request.limit === undefined ? 200 : request.limit
    const rows = snapshots.get(directory)
    if (!rows || (listRevision && listRevision !== directory)) throw new PluginError('stale_context', '推荐列表已更新')
    const start = Number(cursor ?? 0)
    const end = start + limit
    return {
      directory,
      listRevision: directory,
      reread: false,
      total: rows.length,
      items: rows.slice(start, end) as unknown as Json,
      ...(end < rows.length && {next: String(end)})
    } as Json
  })

  return {
    remember,
    async play(songs: Song[], id: string | undefined, signal: AbortSignal): Promise<number> {
      if (!songs?.length) return 0
      const sourceEntryId = id ?? songs[0]?.id
      if (sourceEntryId === undefined || !songs.some(song => song.id === sourceEntryId)) return 0
      await sdk.player.playList({snapshot: remember(songs), sourceEntryId}, {signal})
      return songs.length
    }
  }
}

export type DailyDirectory = ReturnType<typeof dailyDirectory>
export type {TrackRef}
