import type { APIRequestContext, APIResponse } from '@playwright/test';

export interface GraphQLResult<T> { status: number; body: { data?: T; errors?: { message: string }[] }; response: APIResponse }

export class GraphQLClient {
  constructor(private readonly ctx: APIRequestContext, private readonly endpoint = '/graphql') {}

  async query<T = unknown>(query: string, variables?: Record<string, unknown>): Promise<GraphQLResult<T>> {
    const response = await this.ctx.post(this.endpoint, { data: { query, variables } });
    return { status: response.status(), body: await response.json(), response };
  }
}
