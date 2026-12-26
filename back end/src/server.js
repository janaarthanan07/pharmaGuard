'use strict';

require('dotenv').config();
const { createApp } = require('./app');
const { prisma } = require('./db');

const port = Number.parseInt(process.env.PORT || '3000', 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');

const host = process.env.HOST || '0.0.0.0';
const app = createApp();
const server = app.listen(port, host, () => console.log(`INTERACTX API listening on http://${host}:${port}`));

function shutdown(signal) {
  console.log(`${signal} received; shutting down.`);
  server.close(async (error) => {
    await prisma.$disconnect();
    if (error) {
      console.error(error);
      process.exitCode = 1;
    }
    process.exit();
  });
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
