import { resolve } from 'node:path';
import { defineConfig, type Connect, type Plugin } from 'vite';
import { networkSettings } from './networks/settings.ts';

// One page with hash routes: the reader (#<id>) and the publish view (#publish), so hosts like
// dot.li only ever load index.html. The publish view is a lazily loaded chunk.
// publish/index.html only forwards old /publish/ links to /#publish.

/** Old "/publish" and "/publish/" addresses → "/#publish" on the dev and preview servers. */
function publishSlash(): Plugin {
  const redirect: Connect.NextHandleFunction = (req, res, next) => {
    const [path, query] = (req.url ?? '').split('?');
    if (path === '/publish' || path === '/publish/') {
      res.statusCode = 302;
      res.setHeader('Location', `/${query ? `?${query}` : ''}#publish`);
      res.end();
      return;
    }
    next();
  };
  return {
    name: 'publish-trailing-slash',
    configureServer: (server) => void server.middlewares.use(redirect),
    configurePreviewServer: (server) => void server.middlewares.use(redirect),
  };
}

/** Settings of networks/<mode>.json. Vite reads the env after this hook, and puts process.env above .env files. */
function committedSettings(): Plugin {
  return {
    name: 'committed-settings',
    config: (_, { mode }) => void Object.assign(process.env, networkSettings(mode)),
  };
}

export default defineConfig({
  plugins: [committedSettings(), publishSlash()],
  build: {
    rollupOptions: {
      input: {
        reader: resolve(import.meta.dirname, 'index.html'),
        publish: resolve(import.meta.dirname, 'publish/index.html'),
      },
    },
  },
});
