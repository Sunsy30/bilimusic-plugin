/** Business artwork presentation and host-issued reference fallback rules. */

export type ArtworkShape = 'cover' | 'origin' | 'thumbnail'
export type ArtworkPresentation = {
  kind: 'image' | 'placeholder'
  handle?: string
  shape: ArtworkShape
  aspect: '1:1' | '16:9'
  placeholderIcon: 'music' | 'play'
  overlayPlay: boolean
  decorative: boolean
  accessibilityLabel?: string
}

export type ProviderArtworkStatus = 'issued' | 'missing' | 'expired' | 'failed' | 'absent'

export type ProviderArtworkReference = {
  status: ProviderArtworkStatus
  reference?: string
}

const SHAPES: Record<
  ArtworkShape,
  {aspect: ArtworkPresentation['aspect']; placeholderIcon: ArtworkPresentation['placeholderIcon']}
> = {
  cover: {aspect: '1:1', placeholderIcon: 'music'},
  origin: {aspect: '1:1', placeholderIcon: 'music'},
  thumbnail: {aspect: '16:9', placeholderIcon: 'play'}
}

function placeholder(shape: ArtworkShape, label?: string): ArtworkPresentation {
  return {
    kind: 'placeholder',
    shape,
    ...SHAPES[shape],
    overlayPlay: shape === 'thumbnail',
    decorative: true,
    ...(label ? {accessibilityLabel: label} : {})
  }
}

function image(shape: ArtworkShape, handle: string, label?: string): ArtworkPresentation {
  return {
    kind: 'image',
    handle,
    shape,
    ...SHAPES[shape],
    overlayPlay: shape === 'thumbnail',
    decorative: true,
    ...(label ? {accessibilityLabel: label} : {})
  }
}

/**
 * Song covers use the host-issued album handle when available and otherwise
 * fall back to a placeholder (never a raw URL).
 */
export function presentTrackArtwork(handle: string | undefined, failed = false, label?: string): ArtworkPresentation {
  if (handle && !failed) return image('cover', handle, label)
  return placeholder('cover', label)
}

export function presentOriginArtwork(handle: string | undefined, failed = false, label?: string): ArtworkPresentation {
  if (handle && !failed) return image('origin', handle, label)
  return placeholder('origin', label)
}

/**
 * Replacement result thumbnails only accept host-issued provider references
 * (narrow plan B). Expired, missing, failed or absent references fall back to
 * the business placeholder without exposing a raw image URL.
 */
export function presentReplacementThumbnail(
  source: ProviderArtworkReference | undefined,
  label?: string
): ArtworkPresentation {
  if (source?.status === 'issued' && source.reference) return image('thumbnail', source.reference, label)
  return placeholder('thumbnail', label)
}

/** De-duplicates host artwork references while keeping the documented fallback order. */
export function artworkFallbackOrder(...references: (string | undefined)[]): string[] {
  const output: string[] = []
  const seen = new Set<string>()
  for (const reference of references) {
    if (!reference || seen.has(reference)) continue
    seen.add(reference)
    output.push(reference)
  }
  return output
}
