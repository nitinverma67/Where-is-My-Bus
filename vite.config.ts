import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({mode}) => {
  const getMapsKey = () => {
    const env = loadEnv(mode, '.', '');
    return (
      process.env.GOOGLE_MAPS_API_KEY ||
      process.env.VITE_GOOGLE_MAPS_API_KEY ||
      env.GOOGLE_MAPS_API_KEY ||
      env.VITE_GOOGLE_MAPS_API_KEY ||
      ''
    ).trim();
  };

  return {
    plugins: [
      {
        name: 'inject-runtime-config-js',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url === '/config.js' || req.url?.startsWith('/config.js?')) {
              const key = getMapsKey();
              res.setHeader('Cache-Control', 'no-store');
              if (key) {
                res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
                res.end(`window.APP_CONFIG = { googleMapsApiKey: ${JSON.stringify(key)} };\n`);
                return;
              }
            }
            next();
          });
        },
        closeBundle(error?: Error) {
          if (error) return;
          const distDir = path.resolve(__dirname, 'dist');
          if (!fs.existsSync(distDir)) return;

          const portalFiles = [
            'student.html',
            'driver.html',
            'management.html',
            'student.css',
            'driver.css',
            'management.css',
            'student.js',
            'driver.js',
            'management.js',
            'management-navigation.js',
            'management-live-map.js',
            'firebase.js',
            'cloud-sync.js',
            'data.js',
            'route-directions.js',
            'live-map.js',
            'config.js',
          ];

          for (const file of portalFiles) {
            const srcPath = path.resolve(__dirname, file);
            const destPath = path.resolve(distDir, file);
            if (fs.existsSync(srcPath)) {
              fs.copyFileSync(srcPath, destPath);
            }
          }

          const key = getMapsKey();
          const distConfig = path.resolve(distDir, 'config.js');
          if (key) {
            fs.writeFileSync(
              distConfig,
              `window.APP_CONFIG = { googleMapsApiKey: ${JSON.stringify(key)} };\n`,
              'utf8'
            );
          }
        },
      },
    ],
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
