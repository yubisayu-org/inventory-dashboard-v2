import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/**
 * The fonts the numbers on a picture are drawn with, which come with the app.
 *
 * sharp letters an SVG through fontconfig, which looks for fonts on the machine. The server
 * the dashboard runs on has none: every order picture went out as red circles with nothing
 * in them, and no error to say so. So the fonts are shipped in `assets/fonts`, and the
 * drawing library is pointed at that folder and at nothing else. A picture then looks the
 * same wherever it is drawn: this server, the worker, a laptop.
 *
 * Fontconfig reads `FONTCONFIG_FILE` the first time anything is lettered, so this is run
 * when the module that letters is loaded, before it can draw. A `FONTCONFIG_FILE` already
 * set is someone's deliberate choice and is left alone.
 *
 * Returns where the fonts and the settings file are, or null when the fonts are not beside
 * the app, in which case the machine's own are used as before.
 */
export function shippedFonts(): { dir: string; config: string } | null {
  // The folder the app is started from, on the server and in the tests alike. Not a path
  // relative to this file: once built, this file is somewhere inside `.next`.
  const dir = join(process.cwd(), "assets", "fonts")
  if (!existsSync(join(dir, "DejaVuSans-Bold.ttf"))) {
    console.warn(`No fonts in ${dir}: numbers on pictures are drawn with this machine's fonts, if it has any.`)
    return null
  }

  const home = join(tmpdir(), "yubisayu-fontconfig")
  const config = join(home, "fonts.conf")
  mkdirSync(join(home, "cache"), { recursive: true })
  // Written every start: the folder it names moves with each deploy.
  writeFileSync(config, `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>${dir}</dir>
  <cachedir>${join(home, "cache")}</cachedir>
  <alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>
</fontconfig>
`)
  if (!process.env.FONTCONFIG_FILE) process.env.FONTCONFIG_FILE = config
  return { dir, config }
}
