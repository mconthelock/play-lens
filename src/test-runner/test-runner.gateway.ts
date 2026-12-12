import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import type { TestRunnerEvent } from './interfaces/test-runner.interface';

export type DisconnectCleanupHandler = (
  socketId: string,
) => void | Promise<void>;

@WebSocketGateway({
  cors: { origin: '*' },
  namespace: '/test-runner',
})
export class TestRunnerGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(TestRunnerGateway.name);

  @WebSocketServer()
  server: Server;

  private disconnectHandler?: DisconnectCleanupHandler;

  registerDisconnectHandler(handler: DisconnectCleanupHandler): void {
    this.disconnectHandler = handler;
  }

  handleConnection(client: Socket): void {
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket): void {
    this.logger.log(`Client disconnected: ${client.id}`);

    if (this.disconnectHandler) {
      void Promise.resolve(this.disconnectHandler(client.id)).catch(
        (error: unknown) => {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.error(
            `Failed to clean up session on disconnect for ${client.id}: ${message}`,
          );
        },
      );
    }
  }

  emitToClient(
    socketId: string,
    event: TestRunnerEvent | string,
    payload: unknown,
  ): void {
    if (!this.server) {
      this.logger.warn(
        `WebSocket server not initialized; cannot emit "${event}" to ${socketId}`,
      );
      return;
    }

    this.server.to(socketId).emit(event, payload);
  }
}
