"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.listenDesktop = listenDesktop;
exports.openDesktop = openDesktop;
const node_child_process_1 = require("node:child_process");
const node_http_1 = require("node:http");
function listen(server, port, host) {
    return new Promise((resolve, reject) => {
        function onError(error) {
            server.removeListener('listening', onListening);
            reject(error);
        }
        function onListening() {
            server.removeListener('error', onError);
            resolve();
        }
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
    });
}
async function listenDesktop(app, firstPort) {
    if (!Number.isInteger(firstPort) || firstPort < 1 || firstPort > 65535) {
        throw new Error('PORT must be a whole number between 1 and 65535.');
    }
    const ipv4 = (0, node_http_1.createServer)(app);
    const ipv6 = (0, node_http_1.createServer)(app);
    // Bind both loopback addresses so localhost cannot reach a different service over IPv6.
    for (let port = firstPort; port <= Math.min(firstPort + 99, 65535); port++) {
        try {
            await listen(ipv4, port, '127.0.0.1');
            try {
                await listen(ipv6, port, '::1');
            }
            catch (error) {
                const code = error.code;
                if (code !== 'EAFNOSUPPORT' && code !== 'EADDRNOTAVAIL') {
                    await new Promise((resolve) => ipv4.close(() => resolve()));
                    throw error;
                }
            }
            return port;
        }
        catch (error) {
            // Windows can report a reserved or exclusively bound port as access denied.
            const code = error.code;
            if (code !== 'EADDRINUSE' && code !== 'EACCES')
                throw error;
        }
    }
    throw new Error(`No free port found between ${firstPort} and ${Math.min(firstPort + 99, 65535)}.`);
}
function openDesktop(url) {
    if (process.env.STREAMSAY_NO_BROWSER)
        return;
    const onError = (error) => {
        if (error)
            console.error(`Could not open your browser. Open ${url} to use StreamSay.`);
    };
    if (process.platform === 'darwin')
        (0, node_child_process_1.execFile)('/usr/bin/open', [url], onError);
    if (process.platform === 'win32')
        (0, node_child_process_1.execFile)('rundll32.exe', ['url.dll,FileProtocolHandler', url], onError);
}
