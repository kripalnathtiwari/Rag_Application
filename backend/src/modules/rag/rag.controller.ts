import type { NextFunction, Request, Response } from 'express';
import type { RagService } from './rag.service.js';
import type { RagChatInput } from './rag.validation.js';

export class RagController {
  constructor(private readonly service: RagService) {}

  chat = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const input = req.body as RagChatInput;

      if (input.stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        await this.service.chatStream(req.user!, input, {
          onMetadata: (meta) => {
            res.write(`event: metadata\ndata: ${JSON.stringify(meta)}\n\n`);
          },
          onDelta: (delta) => {
            res.write(`event: delta\ndata: ${JSON.stringify({ delta })}\n\n`);
          },
          onDone: (result) => {
            res.write(`event: done\ndata: ${JSON.stringify(result)}\n\n`);
            res.end();
          },
        });
        return;
      }

      const result = await this.service.chat(req.user!, input);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      if (res.headersSent) {
        res.write(
          `event: error\ndata: ${JSON.stringify({ message: err instanceof Error ? err.message : 'Stream failed' })}\n\n`,
        );
        res.end();
        return;
      }
      next(err);
    }
  };
}
