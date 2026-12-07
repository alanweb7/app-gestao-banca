import { defineConfig } from 'vite';

const API_PORT = process.env.PORT || 3180;
const API_TARGET = `http://localhost:${API_PORT}`;

// O Vite serve o frontend (localhost:5173) e repassa /api para a API local
// que possui o banco SQLite (data/masaniello.db).
export default defineConfig({
    server: {
        port: 5173,
        proxy: {
            '/api': API_TARGET
        }
    },
    preview: {
        port: 4173,
        proxy: {
            '/api': API_TARGET
        }
    },
    build: {
        outDir: 'dist'
    }
});
