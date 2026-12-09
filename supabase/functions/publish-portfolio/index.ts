import { createHandler } from './handler.mjs';

Deno.serve(createHandler({
  projectURL: Deno.env.get('SUPABASE_URL') || '',
  githubToken: Deno.env.get('CAMY_GITHUB_PUBLISH_TOKEN') || '',
}));
