/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  // PGlite (the local stand-in for Postgres) must not be bundled, or its WebAssembly fails to load.
  serverExternalPackages: ["@electric-sql/pglite"],
  async rewrites() {
    // The reading page is plain HTML and JavaScript in public/; only the data routes are server code.
    return { beforeFiles: [{ source: "/", destination: "/index.html" }] };
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Links in the document that lead elsewhere must not reveal this app's address.
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;
