#!/usr/bin/env node

const yargs = require('yargs')

// eslint-disable-next-line no-unused-expressions
yargs
    .option('host', {
        alias: 'h',
        type: 'string',
        default: 'https://cdli.earth/',
        description: 'Host URL to use for API calls'
    })
    .option('format', {
        alias: 'f',
        description: 'File format',
        choices: [
            'ndjson',
            'csv',
            'tsv',
            'ntriples',
            'ttl',
            'bibtex',
            'atf'
        ]
    })
    .option('output-file', {
        alias: 'o',
        description: 'Output file (outputs to stdout by default)'
    })
    .option('auth', {
        type: 'boolean',
        description: 'Log in before fetching data'
    })
    .option('save-session', {
        type: 'boolean',
        default: true,
        description: 'With --auth, reuse the login session saved for the host, ' +
            'and save new sessions (disable with --no-save-session)'
    })
    .command(require('./src/export'))
    .command(require('./src/search'))
    .help()
    .argv
