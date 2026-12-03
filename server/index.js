'use strict';
const { createServer } = require('./app');

const port = Number(process.env.PORT || 80);
const host = process.env.HOST || '0.0.0.0';
const srv = createServer();

srv.listen(port, host).then(addr => {
  console.log(`Your8Pool listening on http://${addr.address}:${addr.port} (build ${srv.buildId})`);
});

const shutdown = () => { srv.close().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
