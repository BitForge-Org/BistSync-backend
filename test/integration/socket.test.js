const { describe, it, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { Server } = require('socket.io');
const { io: createClient } = require('socket.io-client');

const { prisma } = require('../helpers/testDb');
const { signToken } = require('../helpers/authHelper');
const initializeSockets = require('../../src/sockets/socketHandler');

function waitForEvent(socket, event, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for "${event}"`));
    }, timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function expectNoEvent(socket, event, waitMs = 150) {
  return new Promise((resolve, reject) => {
    const handler = () => {
      clearTimeout(timer);
      reject(new Error(`Unexpected event "${event}" received`));
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, waitMs);
    socket.once(event, handler);
  });
}

describe('Socket.io Room Isolation & JWT Auth', () => {
  let server;
  let io;
  let baseUrl;
  const clients = [];

  beforeEach(async () => {
    server = http.createServer();
    io = new Server(server, { cors: { origin: '*' } });
    initializeSockets(io);

    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    while (clients.length > 0) {
      clients.pop().disconnect();
    }
    await new Promise((resolve) => io.close(resolve));
  });

  after(async () => {
    await prisma.$disconnect();
  });

  function connectClient() {
    const client = createClient(baseUrl, { transports: ['websocket'] });
    clients.push(client);
    return client;
  }

  it('allows public customer join_cafe and join_session without joining staff rooms', async () => {
    const client = connectClient();
    await waitForEvent(client, 'connect');

    const joinedPromise = waitForEvent(client, 'joined_cafe');
    client.emit('join_cafe', { cafeId: 'cafe-1' });
    const joined = await joinedPromise;
    assert.equal(joined.room, 'cafe_cafe-1');
    assert.equal(joined.role, 'CUSTOMER');

    client.emit('join_session', { sessionId: 'sess-1' });

    const waiterEventCheck = expectNoEvent(client, 'waiter_ping');
    io.to('cafe_cafe-1_waiters').emit('waiter_ping', { ok: true });
    await waiterEventCheck;

    const cafeMsgPromise = waitForEvent(client, 'cafe_ping');
    io.to('cafe_cafe-1').emit('cafe_ping', { ok: true });
    assert.deepEqual(await cafeMsgPromise, { ok: true });
  });

  it('joins matching staff rooms when given valid staff JWT', async () => {
    const waiterToken = signToken({ id: 'u1', cafeId: 'cafe-1', role: 'WAITER' });
    const kitchenToken = signToken({ id: 'u2', cafeId: 'cafe-1', role: 'KITCHEN' });

    const waiterClient = connectClient();
    const kitchenClient = connectClient();
    await Promise.all([waitForEvent(waiterClient, 'connect'), waitForEvent(kitchenClient, 'connect')]);

    const waiterJoined = waitForEvent(waiterClient, 'joined_cafe');
    waiterClient.emit('join_cafe', { cafeId: 'cafe-1', token: waiterToken });
    await waiterJoined;

    const kitchenJoined = waitForEvent(kitchenClient, 'joined_cafe');
    kitchenClient.emit('join_cafe', { cafeId: 'cafe-1', token: kitchenToken });
    await kitchenJoined;

    const waiterPing = waitForEvent(waiterClient, 'waiter_ping');
    const noWaiterForKitchen = expectNoEvent(kitchenClient, 'waiter_ping');
    io.to('cafe_cafe-1_waiters').emit('waiter_ping', { orderId: 'o1' });
    assert.deepEqual(await waiterPing, { orderId: 'o1' });
    await noWaiterForKitchen;

    const kdsPing = waitForEvent(kitchenClient, 'kds_ping');
    const noKdsForWaiter = expectNoEvent(waiterClient, 'kds_ping');
    io.to('cafe_cafe-1_kds').emit('kds_ping', { itemId: 'i1' });
    assert.deepEqual(await kdsPing, { itemId: 'i1' });
    await noKdsForWaiter;
  });

  it('emits auth_error and blocks staff rooms for invalid or cross-cafe tokens', async () => {
    const crossCafeToken = signToken({ id: 'u3', cafeId: 'cafe-other', role: 'WAITER' });

    const badClient = connectClient();
    const crossClient = connectClient();
    await Promise.all([waitForEvent(badClient, 'connect'), waitForEvent(crossClient, 'connect')]);

    const badAuthErr = waitForEvent(badClient, 'auth_error');
    badClient.emit('join_cafe', { cafeId: 'cafe-1', token: 'not-a-jwt' });
    await badAuthErr;

    const crossAuthErr = waitForEvent(crossClient, 'auth_error');
    crossClient.emit('join_cafe', { cafeId: 'cafe-1', token: crossCafeToken });
    await crossAuthErr;

    const noWaiter1 = expectNoEvent(badClient, 'waiter_ping');
    const noWaiter2 = expectNoEvent(crossClient, 'waiter_ping');
    io.to('cafe_cafe-1_waiters').emit('waiter_ping', { secret: true });
    await Promise.all([noWaiter1, noWaiter2]);
  });
});
