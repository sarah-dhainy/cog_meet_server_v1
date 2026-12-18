import type { FastifyInstance } from 'fastify';
import type { RoomsService } from '../../rooms/rooms.service.js';
import type { WebhooksService } from '../../webhooks/webhooks.service.js';
import { callerOf } from '../middleware/auth.js';
import { ok } from '../response.js';
import {
  createRoomBody,
  createTokenBody,
  participantJson,
  participantParam,
  roomJson,
  roomParam,
  sendDataBody,
  tokenJson,
  updateParticipantBody,
} from '../schemas.js';

// Handlers only: validate input, call the service, shape the answer.

export function roomsRoutes(app: FastifyInstance, rooms: RoomsService, webhooks: WebhooksService): void {
  // S1
  app.post('/rooms', async (request, reply) => {
    const body = createRoomBody.parse(request.body);
    const room = await rooms.createRoom(callerOf(request), {
      name: body.name,
      emptyTimeoutSeconds: body.empty_timeout,
      maxParticipants: body.max_participants,
    });
    reply.code(201);
    return ok('room_created', { room: roomJson(room) });
  });

  app.get('/rooms', async (request) => {
    const list = await rooms.listRooms(callerOf(request));
    return ok('rooms_listed', { rooms: list.map(roomJson) });
  });

  app.get('/rooms/:room', async (request) => {
    const { room } = roomParam.parse(request.params);
    return ok('room_found', { room: roomJson(await rooms.getRoom(callerOf(request), room)) });
  });

  // S2
  app.delete('/rooms/:room', async (request) => {
    const { room } = roomParam.parse(request.params);
    await rooms.deleteRoom(callerOf(request), room);
    return ok('room_deleted', { room });
  });

  // S3
  app.get('/rooms/:room/participants', async (request) => {
    const { room } = roomParam.parse(request.params);
    const list = await rooms.listParticipants(callerOf(request), room);
    return ok('participants_listed', { room, participants: list.map(participantJson) });
  });

  // S4
  app.put('/rooms/:room/participants/:identity', async (request) => {
    const { room, identity } = participantParam.parse(request.params);
    const body = updateParticipantBody.parse(request.body);
    const p = await rooms.updateParticipant(callerOf(request), room, identity, {
      permission: body.permission,
      attributes: body.attributes,
    });
    return ok('participant_updated', { room, participant: participantJson(p) });
  });

  // S5
  app.post('/rooms/:room/data', async (request) => {
    const { room } = roomParam.parse(request.params);
    const body = sendDataBody.parse(request.body);
    const result = await rooms.sendData(callerOf(request), room, {
      topic: body.topic,
      payload: typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload),
      destinationIdentities: body.destination_identities,
    });
    return ok('data_sent', { room, topic: body.topic, bytes: result.bytes });
  });

  // T1–T4
  app.post('/rooms/:room/tokens', async (request, reply) => {
    const { room } = roomParam.parse(request.params);
    const body = createTokenBody.parse(request.body);
    const issued = await rooms.createToken(callerOf(request), room, {
      identity: body.identity,
      name: body.name ?? body.identity,
      attributes: { ...body.attributes, ...(body.role ? { role: body.role } : {}) },
      permission: body.permission,
      hidden: body.hidden,
    });
    reply.code(201);
    return ok('token_created', tokenJson(issued));
  });

  // Delivery log (W3): what happened to this project's recent webhooks.
  app.get('/webhooks/deliveries', async (request) => {
    const caller = callerOf(request);
    return ok('deliveries_listed', { deliveries: webhooks.deliveries(caller.tenant.slug, caller.project.slug) });
  });
}
