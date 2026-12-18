import {describe, expect, it} from 'vitest'
import {
  artworkFallbackOrder,
  presentOriginArtwork,
  presentReplacementThumbnail,
  presentTrackArtwork,
  type ProviderArtworkReference
} from '../src/business/artwork.ts'

describe('business artwork presentation (narrow plan B)', () => {
  it('uses host handles for track and origin covers and falls back on missing or failed handles', () => {
    expect(presentTrackArtwork('fixture-art-track-1', false, '明日航标')).toEqual({
      kind: 'image',
      handle: 'fixture-art-track-1',
      shape: 'cover',
      aspect: '1:1',
      placeholderIcon: 'music',
      overlayPlay: false,
      decorative: true,
      accessibilityLabel: '明日航标'
    })
    expect(presentTrackArtwork(undefined)).toEqual({
      kind: 'placeholder',
      shape: 'cover',
      aspect: '1:1',
      placeholderIcon: 'music',
      overlayPlay: false,
      decorative: true
    })
    expect(presentTrackArtwork('fixture-art-track-4', true).kind).toBe('placeholder')
    expect(presentTrackArtwork('').kind).toBe('placeholder')
    expect(presentOriginArtwork('fixture-art-track-2', false, '纸上月光')).toMatchObject({
      kind: 'image',
      handle: 'fixture-art-track-2',
      shape: 'origin',
      aspect: '1:1',
      decorative: true
    })
    expect(presentOriginArtwork(undefined).kind).toBe('placeholder')
  })

  it('only presents provider-issued thumbnail references and never exposes raw URLs', () => {
    const issued: ProviderArtworkReference = {status: 'issued', reference: 'fixture-art-video-1'}
    expect(presentReplacementThumbnail(issued, '纸上月光 官方 MV')).toEqual({
      kind: 'image',
      handle: 'fixture-art-video-1',
      shape: 'thumbnail',
      aspect: '16:9',
      placeholderIcon: 'play',
      overlayPlay: true,
      decorative: true,
      accessibilityLabel: '纸上月光 官方 MV'
    })
    for (const status of ['missing', 'expired', 'failed', 'absent'] as const) {
      const presentation = presentReplacementThumbnail({status, reference: 'https://example.invalid/raw.jpg'})
      expect(presentation).toEqual({
        kind: 'placeholder',
        shape: 'thumbnail',
        aspect: '16:9',
        placeholderIcon: 'play',
        overlayPlay: true,
        decorative: true
      })
      expect(JSON.stringify(presentation)).not.toContain('http')
    }
    expect(presentReplacementThumbnail({status: 'issued'}).kind).toBe('placeholder')
    expect(presentReplacementThumbnail(undefined).kind).toBe('placeholder')
  })

  it('dedupes host artwork references while keeping fallback order', () => {
    expect(artworkFallbackOrder(undefined, 'ref-a', '', 'ref-b', 'ref-a', 'ref-c')).toEqual(['ref-a', 'ref-b', 'ref-c'])
    expect(artworkFallbackOrder()).toEqual([])
  })
})
