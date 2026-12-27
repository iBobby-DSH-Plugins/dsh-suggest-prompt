import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
export type SuggestionActionsProps = PropsRuntime<'conversation.input.right'> & PropsLocale<'suggest-prompt.actions'>;
/** Fill only on an explicit acceptance, never on generation completion. */
export declare function SuggestionActions({ sessionId, useSession, useInput, inputActions, t }: SuggestionActionsProps): import("react").JSX.Element | null;
