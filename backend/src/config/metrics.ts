import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const metricsRegistry = new Registry();

collectDefaultMetrics({
  register: metricsRegistry,
  prefix: 'hybrid_rag_',
});

export const httpRequestDurationSeconds = new Histogram({
  name: 'hybrid_rag_http_request_duration_seconds',
  help: 'HTTP request latency in seconds',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

export const dbQueryDurationSeconds = new Histogram({
  name: 'hybrid_rag_db_query_duration_seconds',
  help: 'Database query latency in seconds',
  labelNames: ['operation'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [metricsRegistry],
});

export const embeddingDurationSeconds = new Histogram({
  name: 'hybrid_rag_embedding_duration_seconds',
  help: 'OpenAI embedding request latency in seconds',
  labelNames: ['model', 'type'] as const,
  buckets: [0.02, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

export const retrievalDurationSeconds = new Histogram({
  name: 'hybrid_rag_retrieval_duration_seconds',
  help: 'Retrieval stage latency in seconds',
  labelNames: ['stage'] as const, // vector | keyword | rrf | rerank
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [metricsRegistry],
});

export const llmGenerationDurationSeconds = new Histogram({
  name: 'hybrid_rag_llm_generation_duration_seconds',
  help: 'OpenAI LLM generation latency in seconds',
  labelNames: ['model', 'streaming'] as const,
  buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40],
  registers: [metricsRegistry],
});

export const openaiTokenUsageTotal = new Counter({
  name: 'hybrid_rag_openai_tokens_total',
  help: 'Total OpenAI tokens consumed',
  labelNames: ['model', 'token_type'] as const, // prompt | completion | embedding
  registers: [metricsRegistry],
});

export const openaiErrorsTotal = new Counter({
  name: 'hybrid_rag_openai_errors_total',
  help: 'Total OpenAI API errors',
  labelNames: ['operation', 'code'] as const,
  registers: [metricsRegistry],
});

export const ingestionQueueDepth = new Gauge({
  name: 'hybrid_rag_ingestion_queue_depth',
  help: 'Current number of jobs in the ingestion queue by state',
  labelNames: ['state'] as const, // waiting | active | delayed | failed
  registers: [metricsRegistry],
});

export const ingestionJobsFailedTotal = new Counter({
  name: 'hybrid_rag_ingestion_jobs_failed_total',
  help: 'Total failed ingestion jobs',
  labelNames: ['reason'] as const,
  registers: [metricsRegistry],
});

export const workerProcessingDurationSeconds = new Histogram({
  name: 'hybrid_rag_worker_processing_duration_seconds',
  help: 'End-to-end document ingestion job duration in seconds',
  labelNames: ['status'] as const,
  buckets: [0.5, 1, 2.5, 5, 10, 30, 60, 120, 300],
  registers: [metricsRegistry],
});
