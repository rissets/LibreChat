import type { Response as ServerResponse } from 'express';
import type { ServerSentEvent } from '~/types';

/**
 * Sends a Server-Sent Event to the client.
 * Empty-string StreamEvent data is silently dropped.
 */
export function sendEvent(res: ServerResponse, event: ServerSentEvent): void {
  if ('data' in event && typeof event.data === 'string' && event.data.length === 0) {
    return;
  }
  res.write(`event: message\ndata: ${JSON.stringify(event)}\n\n`);
}

/**
 * Sends error data in Server Sent Events format and ends the response.
 * @param res - The server response.
 * @param message - The error message.
 */
export function handleError(res: ServerResponse, message: string, statusCode = 400): void {
  // VA-99: Only emit SSE error framing if an SSE stream has already started; otherwise return proper HTTP error status.
  const contentType = String(res.getHeader?.('Content-Type') ?? '');
  if (!res.headersSent && !contentType.includes('text/event-stream')) {
    res.status(statusCode).json({ error: 'STREAM_ERROR', message });
    return;
  }
  res.write(`event: error\ndata: ${JSON.stringify(message)}\n\n`);
  res.end();
}
