const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { after, before, beforeEach, describe, it } = require('node:test')

const { Client } = require('../src/client')
const { authenticate } = require('../src/command')
const sessions = require('../src/session')

// Behaves like the login of the CDLI framework: the session cookie is set by
// the login page, kept during the 2FA step and renewed once the user is logged
// in. The login page redirects logged in users, and wrong credentials or 2FA
// tokens show the form again.
function createServer () {
    const states = new Map()
    let lastId = 0
    const newSession = state => {
        const id = `session${++lastId}`
        states.set(id, state)
        return id
    }

    const server = http.createServer((request, response) => {
        let body = ''
        request.on('data', chunk => { body += chunk })
        request.on('end', () => {
            const id = ((request.headers.cookie || '').match(/CAKEPHP=([^;]+)/) || [])[1]
            const state = states.get(id)
            const field = name => (body.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`)) || [])[1]

            if (request.url === '/login' && request.method === 'GET') {
                if (state === 'valid') {
                    response.writeHead(302, { Location: '/profile' })
                } else if (state) {
                    response.writeHead(200)
                } else {
                    response.writeHead(200, {
                        'Set-Cookie': [`CAKEPHP=${newSession('anonymous')}; path=/`, 'csrfToken=token; path=/']
                    })
                }
            } else if (request.url === '/login' && request.method === 'POST') {
                if (state && field('username') === 'user' && field('password') === 'secret') {
                    states.set(id, 'pending')
                    response.writeHead(302, { Location: '/verify2fa' })
                } else {
                    response.writeHead(200)
                }
            } else if (request.url === '/verify2fa' && request.method === 'POST') {
                if (state === 'pending' && field('code') === '123456') {
                    states.delete(id)
                    response.writeHead(302, {
                        Location: '/profile',
                        'Set-Cookie': `CAKEPHP=${newSession('valid')}; path=/`
                    })
                } else {
                    response.writeHead(302, { Location: '/verify2fa' })
                }
            } else {
                response.writeHead(200)
            }
            response.end()
        })
    })

    server.isValid = id => states.get(id) === 'valid'
    return server
}

describe('login sessions', () => {
    let server
    let host
    let configDir

    before(async () => {
        server = createServer()
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        host = `http://127.0.0.1:${server.address().port}/`
    })

    after(() => server.close())

    async function logIn () {
        const client = new Client(host)
        await client.login('user', 'secret', '123456')
        return client.session
    }

    beforeEach(() => {
        configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdli-api-client-'))
        process.env.CDLI_CONFIG_DIR = configDir
    })

    it('logs in with the right credentials', async () => {
        const client = new Client(host)

        await client.login('user', 'secret', '123456')

        assert.ok(server.isValid(client.session.CAKEPHP))
        assert.strictEqual(await client.isLoggedIn(), true)
    })

    it('fails with a wrong password', async () => {
        const client = new Client(host)

        await assert.rejects(client.login('user', 'wrong', '123456'), /Login failed/)
    })

    it('fails with a wrong 2FA token', async () => {
        const client = new Client(host)

        await assert.rejects(client.login('user', 'secret', '000000'), /Login failed/)
    })

    it('saves sessions per host, only readable by their owner', () => {
        assert.strictEqual(sessions.loadSession(host), undefined)

        const file = sessions.saveSession(host, { CAKEPHP: 'valid' })
        sessions.saveSession('https://cdli.earth/', { CAKEPHP: 'other' })

        assert.strictEqual(file, path.join(configDir, 'sessions.json'))
        assert.deepStrictEqual(sessions.loadSession(host), { CAKEPHP: 'valid' })
        assert.deepStrictEqual(sessions.loadSession('https://cdli.earth/'), { CAKEPHP: 'other' })
        if (process.platform !== 'win32') {
            assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600)
        }
    })

    it('ignores a broken session file', () => {
        fs.writeFileSync(path.join(configDir, 'sessions.json'), '{')

        assert.strictEqual(sessions.loadSession(host), undefined)
    })

    it('asks for the credentials and saves the session', async () => {
        const client = new Client(host)
        let asked = 0
        const ask = async () => {
            asked++
            return { username: 'user', password: 'secret', token: '123456' }
        }

        await authenticate(client, { host, saveSession: true }, ask)

        assert.strictEqual(asked, 1)
        assert.ok(server.isValid(sessions.loadSession(host).CAKEPHP))
    })

    it('reuses a saved session without asking for the credentials', async () => {
        const session = await logIn()
        sessions.saveSession(host, session)
        const client = new Client(host)
        const ask = async () => assert.fail('the credentials should not be asked')

        await authenticate(client, { host, saveSession: true }, ask)

        assert.strictEqual(client.session.CAKEPHP, session.CAKEPHP)
        assert.strictEqual(await client.isLoggedIn(), true)
    })

    it('logs in again when the saved session expired', async () => {
        sessions.saveSession(host, { CAKEPHP: 'expired' })
        const client = new Client(host)
        let asked = 0
        const ask = async () => {
            asked++
            return { username: 'user', password: 'secret', token: '123456' }
        }

        await authenticate(client, { host, saveSession: true }, ask)

        assert.strictEqual(asked, 1)
        assert.ok(server.isValid(sessions.loadSession(host).CAKEPHP))
    })

    it('neither reads nor saves sessions with --no-save-session', async () => {
        sessions.saveSession(host, { ...await logIn(), saved: 'yes' })
        const saved = fs.readFileSync(sessions.getSessionFile(), 'utf8')
        const client = new Client(host)
        let asked = 0
        const ask = async () => {
            asked++
            return { username: 'user', password: 'secret', token: '123456' }
        }

        await authenticate(client, { host, saveSession: false }, ask)

        assert.strictEqual(asked, 1)
        assert.strictEqual(client.session.saved, undefined)
        assert.strictEqual(fs.readFileSync(sessions.getSessionFile(), 'utf8'), saved)
    })
})
