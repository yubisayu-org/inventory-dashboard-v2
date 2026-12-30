// Browser only: it hands files to the phone's share sheet.

/**
 * What the server says it drew, by product id. Null when it did not say, which is not the
 * same as {}: that is a picture drawn with no numbers on it.
 */
function readShown(res: Response): Record<number, number> | null {
  try {
    return JSON.parse(res.headers.get("X-Order-Shown") ?? "null")
  } catch {
    return null
  }
}

async function fetchPicture({ url, filename }: { url: string; filename: string }) {
  const res = await fetch(url, { cache: "no-store" }).catch(() => {
    throw new Error("Could not reach the server")
  })
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    throw new Error(json.error ?? "Failed to draw the picture")
  }
  return { file: new File([await res.blob()], filename, { type: "image/jpeg" }), shown: readShown(res) }
}

/**
 * Fetches each URL and, unless `how` is "save", offers them to the share sheet as JPEG files.
 *
 * `toSave`: object URLs to show for saving: all of them when she asked to save, or when
 * sharing is unavailable or was cancelled; else []. The caller revokes them. `shown[i]`:
 * what picture i asked for, by product id: {} when it was drawn with no numbers, null when
 * the server did not say.
 *
 * Saving is its own way and not only what is left when sharing fails, because an iPhone's
 * share sheet, opened by a page, has no "Save Image" in it, and WeChat takes no picture
 * from it at all. A picture shown on the page can be pressed and held, and saved to Photos.
 *
 * Throws, with a message to show, when a picture could not be fetched. Nothing is shared
 * then: a set with one missing would look complete to her.
 */
export async function sharePictures(
  pictures: { url: string; filename: string }[],
  how: "share" | "save" = "share",
): Promise<{ toSave: string[]; shown: (Record<number, number> | null)[] }> {
  // All at once, because a phone opens the share sheet only for a short while after the tap.
  const fetched = await Promise.all(pictures.map(fetchPicture))
  const files = fetched.map((picture) => picture.file)
  const shown = fetched.map((picture) => picture.shown)

  if (how === "share" && navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files })
      return { toSave: [], shown }
    } catch {
      // Cancelled, or refused because the pictures took too long to arrive. Neither is a
      // failure: the pictures are here, so they are given to her to save by hand.
    }
  }
  return { toSave: files.map((file) => URL.createObjectURL(file)), shown }
}

// ─── On a computer ──────────────────────────────────────────────────────────
//
// A computer has what a phone lacks: a file can be put straight into its downloads. So
// nothing is shown for saving by hand.

type Shown = Record<number, number> | null

/** Saves the picture as a file, the way a download link does. Resolves to what it asked for. */
export async function downloadPicture(picture: { url: string; filename: string }): Promise<Shown> {
  const { file, shown } = await fetchPicture(picture)
  const url = URL.createObjectURL(file)
  const link = document.createElement("a")
  link.href = url
  link.download = picture.filename
  document.body.append(link)
  link.click()
  link.remove()
  // The browser needs it for a moment after the click; a minute is far more than it takes.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return shown
}
