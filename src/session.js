const fs = require('fs')
const os = require('os')
const path = require('path')

// Login sessions are saved per host, so `--auth` doesn't ask for the
// credentials and 2FA token on every run. The file gives access to the
// account while the session lasts, so only its owner can read it.
function getConfigDir () {
    if (process.env.CDLI_CONFIG_DIR) {
        return process.env.CDLI_CONFIG_DIR
    }

    if (process.platform === 'win32' && process.env.APPDATA) {
        return path.join(process.env.APPDATA, 'cdli-api-client')
    }

    return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'cdli-api-client')
}

function getSessionFile () {
    return path.join(getConfigDir(), 'sessions.json')
}

function readSessions () {
    try {
        const sessions = JSON.parse(fs.readFileSync(getSessionFile(), 'utf8'))
        return sessions && typeof sessions === 'object' ? sessions : {}
    } catch (error) {
        // A missing or broken file just means there are no saved sessions
        return {}
    }
}

function loadSession (host) {
    return readSessions()[host]
}

function saveSession (host, session) {
    const file = getSessionFile()
    const sessions = readSessions()
    sessions[host] = session

    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, JSON.stringify(sessions, null, 4) + '\n', { mode: 0o600 })
    // The mode above is only used when the file is created
    fs.chmodSync(file, 0o600)

    return file
}

module.exports = { getSessionFile, loadSession, saveSession }
