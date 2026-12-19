// React bindings for @sidetable/bunting-web. Reads are synchronous and go through
// useSyncExternalStore, so a server render and the first client render read
// the same document and hydration has nothing to correct.

import {
	createContext,
	createElement,
	useContext,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from 'react';
import {
	Bunting,
	type BrowserDocument,
	type FlagRef,
} from '@sidetable/bunting-web';

const BuntingContext = createContext<Bunting | null>(null);

export interface BuntingProviderProps {
	/** A client you created. */
	client?: Bunting;
	/**
	 * Or a document, such as one passed from a server component: the provider
	 * creates a client from it once. With neither, the client reads the
	 * handoff tag in the page.
	 */
	document?: BrowserDocument | null;
	children?: ReactNode;
}

export function BuntingProvider(props: BuntingProviderProps) {
	const [client] = useState(
		() =>
			props.client ??
			new Bunting(
				props.document === undefined ? {} : { initial: props.document },
			),
	);
	return createElement(
		BuntingContext.Provider,
		{ value: props.client ?? client },
		props.children,
	);
}

/** The client from the nearest BuntingProvider. */
export function useBunting(): Bunting {
	const client = useContext(BuntingContext);
	if (!client) {
		throw new Error('useBunting needs a <BuntingProvider> above it');
	}
	return client;
}

/** A flag's value, through a generated accessor. Re-renders when it changes. */
export function useFlag<T>(flag: FlagRef<T>): T {
	const client = useBunting();
	const read = () => client.get(flag);
	return useSyncExternalStore(client.subscribe, read, read);
}

export type { BrowserDocument, FlagRef } from '@sidetable/bunting-web';
