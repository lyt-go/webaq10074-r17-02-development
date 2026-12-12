// 让前端 ESM 模块可以在 Node 下直接加载：把 Vite 的 import.meta.env.BASE_URL 替换为 '/'。
export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (result.format === 'module') {
    const source = typeof result.source === 'string'
      ? result.source
      : result.source ? Buffer.from(result.source).toString('utf8') : '';
    if (source.includes('import.meta.env')) {
      return {
        format: 'module',
        source: source.replaceAll('import.meta.env.BASE_URL', '"/"'),
        shortCircuit: true,
      };
    }
  }
  return result;
}
