import { execFile } from 'node:child_process';
import { createServer, type RequestListener, type Server } from 'node:http';

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    function onError(error: Error) {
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

export async function listenDesktop(app: RequestListener, firstPort: number): Promise<number> {
  if (!Number.isInteger(firstPort) || firstPort < 1 || firstPort > 65535) {
    throw new Error('PORT must be a whole number between 1 and 65535.');
  }
  const ipv4 = createServer(app);
  const ipv6 = createServer(app);
  // Bind both loopback addresses so localhost cannot reach a different service over IPv6.
  for (let port = firstPort; port <= Math.min(firstPort + 99, 65535); port++) {
    try {
      await listen(ipv4, port, '127.0.0.1');
      try {
        await listen(ipv6, port, '::1');
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EAFNOSUPPORT' && code !== 'EADDRNOTAVAIL') {
          await new Promise<void>((resolve) => ipv4.close(() => resolve()));
          throw error;
        }
      }
      return port;
    } catch (error) {
      // Windows can report a reserved or exclusively bound port as access denied.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error;
    }
  }
  throw new Error(`No free port found between ${firstPort} and ${Math.min(firstPort + 99, 65535)}.`);
}

export function openDesktop(url: string): void {
  if (process.env.STREAMSAY_NO_BROWSER) return;
  const onError = (error: Error | null) => {
    if (error) console.error(`Could not open your browser. Open ${url} to use StreamSay.`);
  };
  if (process.platform === 'darwin') execFile('/usr/bin/open', [url], onError);
  if (process.platform === 'win32') execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], onError);
}
