import type { NextFunction, Request, Response } from 'express';
import { ValidationError } from '../../utils/errors.js';
import type { DocumentsService } from './documents.service.js';
import type { ListDocumentsQuery, UploadDocumentBody } from './documents.validation.js';

export class DocumentsController {
  constructor(private readonly service: DocumentsService) {}

  upload = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.file) {
        throw new ValidationError('Multipart file field "file" is required');
      }

      const result = await this.service.uploadDocument({
        user: req.user!,
        file: {
          originalname: req.file.originalname,
          mimetype: req.file.mimetype,
          buffer: req.file.buffer,
        },
        body: req.body as UploadDocumentBody,
        ipAddress: req.ip,
      });

      res.status(202).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.service.listDocuments(req.user!, req.query as unknown as ListDocumentsQuery);
      res.status(200).json({
        success: true,
        data: result.documents,
        meta: result.pagination,
      });
    } catch (err) {
      next(err);
    }
  };

  getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const document = await this.service.getDocument(req.user!, String(req.params.id));
      res.status(200).json({
        success: true,
        data: document,
      });
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.service.deleteDocument(req.user!, String(req.params.id), req.ip);
      res.status(200).json({
        success: true,
        data: { message: 'Document deleted successfully' },
      });
    } catch (err) {
      next(err);
    }
  };

  reprocess = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.service.reprocessDocument(req.user!, String(req.params.id), req.ip);
      res.status(202).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  };
}
