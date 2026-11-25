import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');

  const getConfigKey = () => {
    const configPath = path.resolve(__dirname, 'config.js');
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, 'utf8');
      const match = content.match(/googleMapsApiKey\s*:\s*["']([^"']+)["']/);
      if (match && match[1] && match[1].trim()) {
        return match[1].trim();
      }
    }
    return '';
  };

  const getEnvKey = () => {
    return (
      process.env.GOOGLE_MAPS_API_KEY ||
      process.env.VITE_GOOGLE_MAPS_API_KEY ||
      env.GOOGLE_MAPS_API_KEY ||
      env.VITE_GOOGLE_MAPS_API_KEY ||
      ''
    ).trim();
  };

  const buildRuntimeConfigJs = () => {
    const configKey = getConfigKey();
    const envKey = getEnvKey();
    if (envKey && configKey && envKey !== configKey) {
      return (
        `(function () {\n` +
        `  var host = (window.location && window.location.hostname) || "";\n` +
        `  var isCloudPreview = /(^|\\.)run\\.app$/i.test(host) || /(^|\\.)googleusercontent\\.com$/i.test(host);\n` +
        `  window.APP_CONFIG = {\n` +
        `    googleMapsApiKey: isCloudPreview ? ${JSON.stringify(envKey)} : ${JSON.stringify(configKey)}\n` +
        `  };\n` +
        `})();\n`
      );
    }
    const chosen = configKey || envKey;
    return chosen ? `window.APP_CONFIG = { googleMapsApiKey: ${JSON.stringify(chosen)} };\n` : '';
  };

  return {
    plugins: [
      {
        name: 'inject-runtime-config-js',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url === '/config.js' || req.url?.startsWith('/config.js?')) {
              const payload = buildRuntimeConfigJs();
              res.setHeader('Cache-Control', 'no-store');
              if (payload) {
                res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
                res.end(payload);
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

          const srcImagesDir = path.resolve(__dirname, 'images');
          const distImagesDir = path.join(distDir, 'images');
          if (fs.existsSync(srcImagesDir)) {
            fs.mkdirSync(distImagesDir, { recursive: true });
            for (const imgFile of fs.readdirSync(srcImagesDir)) {
              const srcImg = path.join(srcImagesDir, imgFile);
              const destImg = path.join(distImagesDir, imgFile);
              if (fs.statSync(srcImg).isFile()) {
                fs.copyFileSync(srcImg, destImg);
              }
            }
          }

          const payload = buildRuntimeConfigJs();
          const distConfig = path.resolve(distDir, 'config.js');
          if (payload) {
            fs.writeFileSync(distConfig, payload, 'utf8');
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
