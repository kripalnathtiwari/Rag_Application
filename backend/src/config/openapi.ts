export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Hybrid RAG SaaS Platform API',
    version: '1.0.0',
    description:
      'Production-ready, multi-tenant Retrieval-Augmented Generation (RAG) REST API with pgvector semantic search, PostgreSQL Full-Text Search, Reciprocal Rank Fusion (RRF), optional reranking, OpenAI Responses API, BullMQ ingestion, and Cloudflare R2 storage.',
  },
  servers: [
    {
      url: '/',
      description: 'Current server',
    },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              requestId: { type: 'string' },
            },
          },
        },
      },
      Citation: {
        type: 'object',
        properties: {
          documentId: { type: 'string', format: 'uuid' },
          documentTitle: { type: 'string' },
          document: { type: 'string', example: 'DSA Notes.pdf' },
          page: { type: 'integer', nullable: true, example: 24 },
          chunkId: { type: 'string', format: 'uuid' },
          score: { type: 'number' },
        },
      },
      SearchRequest: {
        type: 'object',
        required: ['query'],
        properties: {
          query: { type: 'string', example: 'How does binary search work?' },
          courseId: { type: 'string' },
          documentIds: { type: 'array', items: { type: 'string', format: 'uuid' } },
          topK: { type: 'integer', default: 8 },
          candidates: { type: 'integer', default: 30 },
          rrfK: { type: 'integer', default: 60 },
          language: { type: 'string', default: 'english' },
          rerank: { type: 'boolean' },
        },
      },
      RagChatRequest: {
        type: 'object',
        required: ['question'],
        properties: {
          question: { type: 'string', example: 'Explain binary search time complexity.' },
          conversationId: { type: 'string', format: 'uuid' },
          courseId: { type: 'string' },
          documentIds: { type: 'array', items: { type: 'string', format: 'uuid' } },
          topK: { type: 'integer', default: 8 },
          rerank: { type: 'boolean' },
          language: { type: 'string', default: 'english' },
          model: { type: 'string', example: 'gpt-4.1-mini' },
          maxOutputTokens: { type: 'integer', default: 1500 },
          stream: { type: 'boolean', default: false },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'Liveness probe',
        responses: { 200: { description: 'Service is alive' } },
      },
    },
    '/ready': {
      get: {
        tags: ['Health'],
        summary: 'Readiness probe (PostgreSQL & Redis)',
        responses: {
          200: { description: 'Dependencies are ready' },
          503: { description: 'One or more dependencies are unavailable' },
        },
      },
    },
    '/metrics': {
      get: {
        tags: ['Observability'],
        summary: 'Prometheus / Grafana metrics endpoint',
        responses: { 200: { description: 'Prometheus metrics text' } },
      },
    },
    '/api/v1/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new tenant organization and admin user',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password', 'tenantName'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8 },
                  tenantName: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Tenant and admin user created' }, 409: { description: 'Duplicate user' } },
      },
    },
    '/api/v1/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate and receive JWT access & refresh tokens',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                  tenantId: { type: 'string', format: 'uuid' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Authenticated' }, 401: { description: 'Invalid credentials' } },
      },
    },
    '/api/v1/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate refresh token and issue a new token pair',
        responses: { 200: { description: 'Tokens refreshed' }, 401: { description: 'Invalid or revoked token' } },
      },
    },
    '/api/v1/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke refresh token',
        responses: { 200: { description: 'Logged out' } },
      },
    },
    '/api/v1/auth/users': {
      post: {
        tags: ['Auth'],
        summary: 'Create a user within the authenticated admin tenant',
        security: [{ bearerAuth: [] }],
        responses: { 201: { description: 'User created' }, 403: { description: 'Admin role required' } },
      },
    },
    '/api/v1/documents': {
      post: {
        tags: ['Documents'],
        summary: 'Upload a document (PDF, DOCX, TXT, Markdown, CSV) and enqueue ingestion',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: { type: 'string', format: 'binary' },
                  title: { type: 'string' },
                  courseId: { type: 'string' },
                  metadata: { type: 'string', description: 'JSON object string' },
                },
              },
            },
          },
        },
        responses: { 202: { description: 'Document queued for ingestion' }, 409: { description: 'Duplicate SHA-256' } },
      },
      get: {
        tags: ['Documents'],
        summary: 'List tenant documents',
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Paginated document list' } },
      },
    },
    '/api/v1/documents/{id}': {
      get: {
        tags: ['Documents'],
        summary: 'Get document metadata by ID',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Document details' }, 404: { description: 'Not found' } },
      },
      delete: {
        tags: ['Documents'],
        summary: 'Delete document, chunks, and R2 storage object',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Document deleted' } },
      },
    },
    '/api/v1/documents/{id}/reprocess': {
      post: {
        tags: ['Documents'],
        summary: 'Re-enqueue document for text extraction and embedding',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 202: { description: 'Reprocessing queued' } },
      },
    },
    '/api/v1/ingestion/{jobId}': {
      get: {
        tags: ['Ingestion'],
        summary: 'Get BullMQ ingestion job status',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Job status' }, 404: { description: 'Job not found' } },
      },
    },
    '/api/v1/ingestion/{jobId}/progress': {
      get: {
        tags: ['Ingestion'],
        summary: 'Get BullMQ ingestion job progress percentage and stage',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Job progress' } },
      },
    },
    '/api/v1/search/semantic': {
      post: {
        tags: ['Search'],
        summary: 'pgvector cosine similarity search',
        security: [{ bearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SearchRequest' } } } },
        responses: { 200: { description: 'Semantic search results' } },
      },
    },
    '/api/v1/search/keyword': {
      post: {
        tags: ['Search'],
        summary: 'PostgreSQL Full-Text Search (tsvector + websearch_to_tsquery + ts_rank_cd)',
        security: [{ bearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SearchRequest' } } } },
        responses: { 200: { description: 'Keyword search results' } },
      },
    },
    '/api/v1/search/hybrid': {
      post: {
        tags: ['Search'],
        summary: 'Hybrid search combining semantic and keyword search via Reciprocal Rank Fusion (RRF) and optional reranking',
        security: [{ bearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SearchRequest' } } } },
        responses: { 200: { description: 'Hybrid search results' } },
      },
    },
    '/api/v1/rag/chat': {
      post: {
        tags: ['RAG'],
        summary: 'Ask a grounded question with hybrid retrieval, OpenAI Responses API, citations, and optional SSE streaming',
        security: [{ bearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RagChatRequest' } } } },
        responses: { 200: { description: 'Generated answer and verified citations' } },
      },
    },
    '/api/v1/rag/conversations': {
      get: {
        tags: ['Conversations'],
        summary: 'List user conversations within the tenant',
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Conversations list' } },
      },
    },
    '/api/v1/rag/conversations/{id}': {
      get: {
        tags: ['Conversations'],
        summary: 'Get conversation and message history',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Conversation and messages' } },
      },
      patch: {
        tags: ['Conversations'],
        summary: 'Rename conversation',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Conversation renamed' } },
      },
      delete: {
        tags: ['Conversations'],
        summary: 'Delete conversation and its messages',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Conversation deleted' } },
      },
    },
  },
} as const;
