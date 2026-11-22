import { WebSocket, WebSocketServer } from "ws";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "@repo/backend-common/config";
import { prismaClient } from "@repo/db/client";

const port = Number(process.env.WS_PORT) || 8080;
const wss = new WebSocketServer({ port });
const roomMembers = new Map<number, Set<WebSocket>>();
const roomTasks = new Map<number, Promise<void>>();

function send(ws: WebSocket, event: object) {
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(event));
    }
}

function verifyToken(token: string) {
    try {
        const claims = jwt.verify(token, JWT_SECRET);
        return typeof claims === "string" ? null : claims;
    } catch {
        return null;
    }
}

wss.on("connection", (ws, request) => {
    const params = new URLSearchParams(request.url?.split("?")[1]);
    const claims = verifyToken(params.get("token") ?? "");
    const userId = claims?.userId;
    if (typeof userId !== "string" || claims?.roomId !== undefined) {
        ws.close(1008, "Unauthorized");
        return;
    }

    const joinedRooms = new Set<number>();

    function leaveRoom(roomId: number) {
        joinedRooms.delete(roomId);
        const members = roomMembers.get(roomId);
        members?.delete(ws);
        if (members?.size === 0) roomMembers.delete(roomId);
    }

    ws.on("message", (data) => {
        let event;
        try {
            event = JSON.parse(data.toString());
        } catch {
            return;
        }

        const roomId = Number(event?.roomId);
        if (!Number.isInteger(roomId) || roomId < 1 || roomId > 2147483647) return;

        // Snapshot and mutations share the same queue so a client cannot miss a drawing
        // between loading the room history and subscribing to updates.
        const previousTask = roomTasks.get(roomId) ?? Promise.resolve();
        const task = previousTask.then(async () => {
            if (ws.readyState !== WebSocket.OPEN) return;

            if (event.type === "join_room") {
                const room = await prismaClient.room.findUnique({ where: { id: roomId } });
                if (!room) {
                    ws.close(1008, "Room not found");
                    return;
                }
                const grant = typeof event.roomToken === "string" ? verifyToken(event.roomToken) : null;
                if (room.password && room.adminId !== userId &&
                    (grant?.userId !== userId || grant.roomId !== roomId)) {
                    ws.close(4003, "Room password required");
                    return;
                }

                const history = await prismaClient.chat.findMany({
                    where: { roomId },
                    orderBy: { id: "asc" },
                    select: { message: true }
                });

                if (ws.readyState !== WebSocket.OPEN) return;
                const members = roomMembers.get(roomId) ?? new Set<WebSocket>();
                members.add(ws);
                roomMembers.set(roomId, members);
                joinedRooms.add(roomId);
                send(ws, { type: "room_joined", messages: history.map(({ message }) => message) });
                return;
            }

            if (event.type === "leave_room") {
                leaveRoom(roomId);
                return;
            }

            if (!joinedRooms.has(roomId)) return;

            let update: object;
            if (event.type === "chat" && typeof event.message === "string") {
                const shape = JSON.parse(event.message)?.shape;
                if (typeof shape?.id !== "string" || !["rect", "circle", "pencil", "text"].includes(shape.type)) return;
                await prismaClient.chat.create({ data: { roomId, userId, message: event.message } });
                update = { type: event.type, roomId, message: event.message };
            } else if (event.type === "delete_shape" && typeof event.shapeId === "string") {
                await prismaClient.chat.deleteMany({
                    where: { roomId, message: { contains: `"id":${JSON.stringify(event.shapeId)}` } }
                });
                update = { type: event.type, roomId, shapeId: event.shapeId };
            } else if (event.type === "clear_canvas") {
                await prismaClient.chat.deleteMany({ where: { roomId } });
                update = { type: event.type, roomId };
            } else {
                return;
            }

            for (const member of roomMembers.get(roomId) ?? []) send(member, update);
        }).catch((error) => {
            console.error("Failed to process room event:", error);
            ws.close(1011, "Drawing server error");
        }).finally(() => {
            if (roomTasks.get(roomId) === task) roomTasks.delete(roomId);
        });
        roomTasks.set(roomId, task);
    });

    ws.on("close", () => {
        for (const roomId of joinedRooms) leaveRoom(roomId);
    });
    ws.on("error", (error) => console.error("WebSocket error:", error));
});

console.log(`WebSocket server running on port ${port}`);
