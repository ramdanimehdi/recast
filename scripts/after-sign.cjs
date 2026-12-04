// electron-builder afterSign hook: re-signs the Mac app with the fixed Recast certificate before
// the DMG is made (see scripts/sign-local-mac.sh). Without it every release would get a new
// ad-hoc signature and users would have to grant Screen Recording and Accessibility again.
const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return
  const localKeychain = path.join(os.homedir(), '.recast-signing', 'signing.keychain-db')
  if (!process.env.RECAST_SIGN_KEYCHAIN && !existsSync(localKeychain)) {
    // a release must never ship with an ad-hoc signature
    if (process.env.CI) throw new Error('RECAST_SIGN_KEYCHAIN is not set: the MAC_SIGN_P12 secret is missing')
    console.warn('[recast] no signing keychain: the app keeps its ad-hoc signature')
    return
  }
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  execFileSync('sh', [path.join(__dirname, 'sign-local-mac.sh'), app], { stdio: 'inherit' })
}
