// Browser only: it hands files to the phone's share sheet.

async function fetchPicture({ url, filename }: { url: string; filename: string }): Promise<File> {
  const res = await fetch(url, { cache: "no-store" }).catch(() => {
    throw new Error("Could not reach the server")
  })
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    throw new Error(json.error ?? "Failed to draw the picture")
  }
  return new File([await res.blob()], filename, { type: "image/jpeg" })
}

/**
 * Fetches each URL and offers them to the share sheet as JPEG files. Returns object URLs to
 * show for saving when sharing is unavailable or cancelled, else []. The caller revokes them.
 *
 * Throws, with a message to show, when a picture could not be fetched. Nothing is shared
 * then: a set with one missing would look complete to her.
 */
export async function sharePictures(pictures: { url: string; filename: string }[]): Promise<string[]> {
  // All at once, because a phone opens the share sheet only for a short while after the tap.
  const files = await Promise.all(pictures.map(fetchPicture))

  if (navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files })
      return []
    } catch {
      // Cancelled, or refused because the pictures took too long to arrive. Neither is a
      // failure: the pictures are here, so they are given to her to save by hand.
    }
  }
  return files.map((file) => URL.createObjectURL(file))
}
