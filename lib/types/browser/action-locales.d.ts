/** Touch and keyboard-accessible composer actions. */
export declare const ACTIONS_NS = "suggest-prompt.actions";
export type SuggestionActionKey = 'accept' | 'acceptHint' | 'generate' | 'generateHint' | 'generating' | 'empty' | 'busy' | 'noContext' | 'error';
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface LocaleNamespaceMap {
        'suggest-prompt.actions': SuggestionActionKey;
    }
}
export declare const actionEn: Record<SuggestionActionKey, string>;
export declare const actionZh: Record<SuggestionActionKey, string>;
