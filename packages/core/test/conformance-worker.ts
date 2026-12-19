// A Worker that runs conformance on each request, for workerd.
import { report, run } from './conformance-main.js';

export default {
	async fetch(): Promise<Response> {
		const { text, ok } = report(await run(), 'workerd');
		return new Response(text, { status: ok ? 200 : 500 });
	},
};
