// Read the setting at request time so one image can serve staging and production. robots.txt only asks well-behaved
// crawlers to stay away. It is not access control: staging should also sit behind a login or proxy allow-list.
export const dynamic = "force-dynamic";

export function GET(): Response {
  const policy = process.env.ROBOTS_NOINDEX === "true" ? "Disallow: /" : "Allow: /";
  return new Response(`User-agent: *\n${policy}\n`, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
