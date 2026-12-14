// Preloaded only by the disposable guest-admin Station. Keep ordinary Node
// resolution for every other hostname and preserve TLS hostname verification.
const dns = require('node:dns');
const lookup = dns.lookup;
dns.lookup = (hostname, ...args) =>
  lookup(
    hostname === 'alternate.station.test' ? '127.0.0.1' : hostname,
    ...args,
  );
