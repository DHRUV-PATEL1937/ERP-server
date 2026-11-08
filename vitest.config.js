import {defineConfig} from 'vitest/config';
export default defineConfig({test:{maxWorkers:2,minWorkers:1,hookTimeout:180000}});
