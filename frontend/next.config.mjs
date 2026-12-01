// Standalone output lets the Electron installer bundle only the production server and traced dependencies.
/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
};

export default nextConfig;
