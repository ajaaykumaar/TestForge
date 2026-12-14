import { test as base } from '@playwright/test';
import { ApiClient } from '../api/ApiClient';
import { GraphQLClient } from '../api/GraphQLClient';
import { env, hasCredentials, type Role } from '../config/env';

export const test = base.extend<{
  api: ApiClient;
  gql: GraphQLClient;
  apiAs: (role: Role) => Promise<ApiClient>;
}>({
  /** Anonymous REST client on the built-in `request` fixture (inherits baseURL + extraHTTPHeaders). */
  api: async ({ request }, use) => {
    await use(ApiClient.wrap(request));
  },

  gql: async ({ request }, use) => {
    await use(new GraphQLClient(request));
  },

  /** Authenticated client with its own cookie jar, logged in through the API (no browser needed). */
  apiAs: async ({ baseURL }, use, testInfo) => {
    const clients: ApiClient[] = [];
    await use(async (role) => {
      if (!hasCredentials(role)) testInfo.skip(true, `No ${role} credentials configured`);
      const client = await ApiClient.create(baseURL ?? env.baseURL);
      clients.push(client);
      await client.login(env.credentials[role].username, env.credentials[role].password);
      return client;
    });
    await Promise.all(clients.map((c) => c.dispose()));
  },
});
