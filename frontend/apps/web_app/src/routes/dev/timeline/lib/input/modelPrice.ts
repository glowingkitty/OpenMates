// figma-visual-proof: not-required (the sentence moved here unchanged from the model menu)
/** The price of a model as the existing credit rates say it: tokens per credit. */
import type { AIModelMetadata } from '@openmates/ui/src/data/modelsMetadata';
import { formatTokensPerCredit } from '@openmates/ui/src/utils/tokenRateFormat';

/** Empty when the rates are not known. */
export function modelPrice(model: AIModelMetadata, between = ' · '): string {
	const i = model.pricing?.input_tokens_per_credit;
	const o = model.pricing?.output_tokens_per_credit;
	if (!i || !o) return '';
	return `1 credit per ${formatTokensPerCredit(i)} tokens in${between}${formatTokensPerCredit(o)} out`;
}
