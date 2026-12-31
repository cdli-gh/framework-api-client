const FormData = require('form-data')
const fs = require('fs')
const fetch = require('node-fetch')
const parseLinks = require('parse-link-header')
const Emitter = require('./emitter')

function sleep (ms) {
    return new Promise(resolve => setTimeout(resolve, ms))
}

const MIME_TYPES = {
    ndjson: 'application/x-ndjson',
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    ntriples: 'application/n-triples',
    ttl: 'text/turtle',
    bibtex: 'application/x-bibtex',
    atf: 'text/x-c-atf'
}

module.exports.STATUS_SETTING_UP = 0
module.exports.STATUS_RUNNING = 1
module.exports.STATUS_DONE = 2

module.exports.Client = class Client extends Emitter {
    constructor (base) {
        super()

        this.base = base
        this.retryMax = 3
        this.retryDelay = 500
        this._cookies = {}
    }

    async * _fetchPages (path, format, label = path) {
        const mimeType = MIME_TYPES[format]
        if (!mimeType) {
            throw new TypeError(`Format "${format}" unknown`)
        }

        const skipHeader = format === 'csv' || format === 'tsv'

        let retries = 0
        let next = this.base + path
        while (next) {
            const response = await fetch(next, {
                headers: { Accept: mimeType, ...this._getCookieHeaders() }
            })
            this._setCookies(response)

            if (response.status === 504 && retries < this.retryMax) {
                await sleep(this.retryDelay)
                retries++
                this.trigger('entityStateChange', { label, retry: retries })
                continue
            }

            if (response.status >= 400) {
                const error = `'${next}' returned code ${response.status}`
                this.trigger('entityStateChange', { label, error })
                throw new Error(error)
            }

            retries = 0
            this.trigger('entityStateChange', { label, retry: retries, status: module.exports.STATUS_RUNNING })

            const responseType = response.headers.get('content-type').split(';')[0]
            if (responseType !== mimeType) {
                const error = `'${next}' did not return '${format}' but '${responseType}'`
                this.trigger('entityStateChange', { label, error })
                throw new Error(error)
            }

            const links = parseLinks(response.headers.get('Link'))
            next = links && links.next && links.next.url
            this.trigger('entityStateChange', { label, ...links })

            if (skipHeader && links && links.prev) {
                const text = await response.text()
                yield text.slice(text.indexOf('\n') + 1)
            } else {
                yield response.text()
            }
        }

        this.trigger('entityStateChange', { label, status: module.exports.STATUS_DONE })
    }

    _getCookieHeaders () {
        return {
            'X-CSRF-Token': this._cookies.csrfToken,
            Cookie: Object.entries(this._cookies).map(pair => pair.join('=')).join('; ')
        }
    }

    _setCookies (response) {
        const header = response.headers.raw()['set-cookie']

        if (!header) {
            return
        }

        for (const cookie of header) {
            const [key, ...value] = cookie.split(';')[0].split('=')
            this._cookies[key] = decodeURIComponent(value.join('='))
        }
    }

    get session () {
        return { ...this._cookies }
    }

    set session (cookies) {
        this._cookies = { ...cookies }
    }

    async isLoggedIn () {
        // The login page redirects users that are already logged in, and
        // shows the login form to everyone else.
        const response = await fetch(this.base + 'login', {
            headers: this._getCookieHeaders(),
            redirect: 'manual'
        })
        this._setCookies(response)

        const location = response.headers.get('location')
        if (response.status < 300 || response.status >= 400 || !location) {
            return false
        }

        // A redirect back to the login page (e.g. from http to https) doesn't
        // mean that the user is logged in.
        const loginPath = new URL('login', this.base).pathname
        return new URL(location, this.base).pathname !== loginPath
    }

    async login (username, password, token) {
        if (!this._cookies.csrfToken) {
            this._setCookies(await fetch(this.base + 'login'))
        }

        const loginBody = new FormData()
        loginBody.append('username', username)
        loginBody.append('password', password)

        const loginResponse = await fetch(this.base + 'login', {
            method: 'POST',
            body: loginBody,
            headers: this._getCookieHeaders()
        })
        this._setCookies(loginResponse)

        if (loginResponse.status >= 400) {
            throw new Error('Login failed')
        }

        const tokenBody = new FormData()
        tokenBody.append('code', token || 'random_code_value')

        const tokenResponse = await fetch(loginResponse.url, {
            method: 'POST',
            body: tokenBody,
            headers: this._getCookieHeaders(),
            redirect: 'manual'
        })
        this._setCookies(tokenResponse)

        if (tokenResponse.status >= 400) {
            throw new Error('2FA failed')
        }

        // A wrong username, password or 2FA token shows the form again with
        // an error message, without an error status.
        if (!await this.isLoggedIn()) {
            throw new Error('Login failed: check the username, password and 2FA token')
        }
    }

    async export (format = 'ntriples', entities = [], fileName) {
        const file = fileName
            ? fs.createWriteStream(fileName)
            : process.stdout

        return Promise.allSettled(entities.map(async entity => {
            this.trigger('entityStateChange', { label: entity, status: module.exports.STATUS_SETTING_UP })

            const pages = this._fetchPages(entity, format)

            for await (const page of pages) {
                file.write(page)
            }
        }))
    }

    async search (format = 'ntriples', query, fileName) {
        const file = fileName
            ? fs.createWriteStream(fileName)
            : process.stdout

        const label = 'search'
        this.trigger('entityStateChange', { label, status: module.exports.STATUS_SETTING_UP })

        const pages = this._fetchPages('search?' + query, format, label)

        for await (const page of pages) {
            file.write(page)
        }
    }
}
