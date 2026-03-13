import type { APIRoute } from 'astro';

const ZEABUR_API = 'https://api.zeabur.com/graphql';

export const POST: APIRoute = async ({ request }) => {
  const token = request.headers.get('x-zeabur-token');
  const body = await request.text();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers['Cookie'] = `token=${token}`;
  }

  const res = await fetch(ZEABUR_API, {
    method: 'POST',
    headers,
    body,
  });

  const data = await res.text();
  return new Response(data, {
    status: res.status,
    headers: { 'Content-Type': 'application/json' },
  });
};
