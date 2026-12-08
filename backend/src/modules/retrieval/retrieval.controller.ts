import type { NextFunction, Request, Response } from 'express';
import type { HybridRetrievalService } from './retrieval.service.js';
import type { SearchRequestInput } from './retrieval.validation.js';

export class RetrievalController {
  constructor(private readonly service: HybridRetrievalService) {}

  semantic = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.service.semanticSearch(req.user!, req.body as SearchRequestInput);
      res.status(200).json({
        success: true,
        data: {
          mode: 'semantic',
          results: result.chunks,
          timingMs: result.timingMs,
        },
      });
    } catch (err) {
      next(err);
    }
  };

  keyword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.service.keywordSearch(req.user!, req.body as SearchRequestInput);
      res.status(200).json({
        success: true,
        data: {
          mode: 'keyword',
          results: result.chunks,
          timingMs: result.timingMs,
        },
      });
    } catch (err) {
      next(err);
    }
  };

  hybrid = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.service.hybridSearch(req.user!, req.body as SearchRequestInput);
      res.status(200).json({
        success: true,
        data: {
          mode: 'hybrid',
          results: result.chunks,
          reranked: result.reranked,
          rerankerProvider: result.rerankerProvider,
          timings: result.timings,
        },
      });
    } catch (err) {
      next(err);
    }
  };
}
