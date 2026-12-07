import {
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QuestionType } from '../database/enums';

export interface SingleQuestionRegenInput {
  questionType: string;
  difficultyLevel: string;
  learningObjectiveText: string;
  sourceText: string;
  locale: string;
  previousQuestionText: string;
  instructions?: string;
  numCorrectOptions?: number | null;
  numIncorrectOptions?: number | null;
  previousOptionCount?: number;
  previousCorrectCount?: number;
}

export interface RegeneratedMcqResult {
  questionText: string;
  answer: Array<{
    answerText: string;
    isCorrect: boolean;
    explanation: string;
  }>;
}

export interface RegeneratedMatchingResult {
  questionText: string;
  column_a_answers: Array<{ label: string; text: string }>;
  column_b_answers: Array<{ label: string; text: string }>;
  answers: Array<{ term: string; definition: string; explanation: string }>;
}

export type SingleQuestionRegenOutput =
  | RegeneratedMcqResult
  | RegeneratedMatchingResult;

@Injectable()
export class FewShotRegeneratorService {
  private readonly logger = new Logger(FewShotRegeneratorService.name);

  constructor(private readonly configService: ConfigService) {}

  async regenerateQuestion(
    input: SingleQuestionRegenInput,
  ): Promise<SingleQuestionRegenOutput> {
    const apiKey =
      this.configService.get<string>('LLM_API_KEY') ||
      this.configService.get<string>('OPENAI_API_KEY') ||
      this.configService.get<string>('DEEPINFRA_API_KEY');
    const baseUrl = (
      this.configService.get<string>('LLM_BASE_URL') ||
      this.configService.get<string>('OPENAI_BASE_URL') ||
      'https://api.deepinfra.com/v1/openai'
    ).replace(/\/+$/, '');
    const model =
      this.configService.get<string>('LLM_MODEL') ||
      this.configService.get<string>('GENERATOR_MODEL') ||
      'Qwen/Qwen3.8-Flash';

    if (!apiKey) {
      throw new ServiceUnavailableException(
        'LLM_API_KEY is not configured for single-question few-shot regeneration',
      );
    }

    const { systemPrompt, userPrompt } = this.buildFewShotPrompts(input);
    this.logger.debug(
      `Regenerating single ${input.questionType} question via model=${model}`,
    );

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new ServiceUnavailableException(
        `LLM regeneration request failed (${response.status}): ${errText.slice(0, 200)}`,
      );
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data?.choices?.[0]?.message?.content;
    if (!rawContent) {
      throw new InternalServerErrorException(
        'LLM returned an empty response during question regeneration',
      );
    }

    const parsed = this.extractJson(rawContent);
    this.validateOutput(input.questionType, parsed);
    return parsed;
  }

  private buildFewShotPrompts(input: SingleQuestionRegenInput): {
    systemPrompt: string;
    userPrompt: string;
  } {
    const isMatching = input.questionType === QuestionType.MATCHING;
    const isMultiSelect =
      input.questionType === QuestionType.MULTIPLE_CHOICE_MULTI_SELECT;

    const systemPrompt = [
      'You are an expert assessment item writer.',
      'Regenerate ONE fresh, non-duplicate question grounded strictly in the provided source text and learning objective.',
      `Target locale: ${input.locale}.`,
      'Return ONLY valid JSON matching the exact schema in the examples—no markdown fences, no commentary.',
    ].join(' ');

    const fewShotExamples = isMatching
      ? `Example (MATCHING):
{
  "questionText": "Match each photosynthesis component in Column A with its primary role in Column B.",
  "column_a_answers": [
    { "label": "Option-A", "text": "Chlorophyll" },
    { "label": "Option-B", "text": "Stomata" },
    { "label": "Option-C", "text": "ATP" }
  ],
  "column_b_answers": [
    { "label": "Option-B", "text": "Gas exchange pores on leaves" },
    { "label": "Option-C", "text": "Energy carrier produced in light reactions" },
    { "label": "Option-A", "text": "Pigment that absorbs light energy" }
  ],
  "answers": [
    { "term": "Chlorophyll", "definition": "Pigment that absorbs light energy", "explanation": "Chlorophyll captures photons in the thylakoid membrane." },
    { "term": "Stomata", "definition": "Gas exchange pores on leaves", "explanation": "Stomata allow CO2 entry and O2 release." },
    { "term": "ATP", "definition": "Energy carrier produced in light reactions", "explanation": "ATP powers carbon fixation in the Calvin cycle." }
  ]
}`
      : isMultiSelect
        ? `Example (MULTIPLE_CHOICE_MULTI_SELECT):
{
  "questionText": "Which TWO inputs are directly consumed during photosynthesis in plant chloroplasts?",
  "answer": [
    { "answerText": "Carbon dioxide", "isCorrect": true, "explanation": "Plants fix carbon dioxide into glucose." },
    { "answerText": "Water", "isCorrect": true, "explanation": "Water is split during the light-dependent reactions." },
    { "answerText": "Oxygen", "isCorrect": false, "explanation": "Oxygen is released as a byproduct, not consumed." },
    { "answerText": "Nitrogen gas", "isCorrect": false, "explanation": "Atmospheric nitrogen is not an input to photosynthesis." }
  ]
}`
        : `Example (${input.questionType}):
{
  "questionText": "Where inside a plant cell do the light-dependent reactions of photosynthesis occur?",
  "answer": [
    { "answerText": "Chloroplast thylakoid membranes", "isCorrect": true, "explanation": "Chlorophyll in thylakoids absorbs light energy." },
    { "answerText": "Mitochondrial matrix", "isCorrect": false, "explanation": "Mitochondria perform cellular respiration, not photosynthesis." },
    { "answerText": "Cell wall", "isCorrect": false, "explanation": "The cell wall provides structural support only." },
    { "answerText": "Golgi apparatus", "isCorrect": false, "explanation": "The Golgi modifies and packages proteins." }
  ]
}`;

    const defaultCorrect = isMultiSelect
      ? input.numCorrectOptions ??
        (input.previousCorrectCount && input.previousCorrectCount > 1
          ? input.previousCorrectCount
          : 2)
      : 1;
    const targetTotal =
      input.numCorrectOptions != null && input.numIncorrectOptions != null
        ? input.numCorrectOptions + input.numIncorrectOptions
        : input.previousOptionCount && input.previousOptionCount >= 3
          ? input.previousOptionCount
          : defaultCorrect + (input.numIncorrectOptions ?? 3);
    const defaultIncorrect = Math.max(1, targetTotal - defaultCorrect);

    const optionGuidance = !isMatching
      ? `Option rules: Include ${defaultCorrect} correct option(s) and ${defaultIncorrect} plausible distractor(s) (${defaultCorrect + defaultIncorrect} options total).`
      : 'Include 3 to 4 matching pairs with shuffled column_b_answers.';

    const userPrompt = [
      fewShotExamples,
      '',
      'Now regenerate ONE different question for:',
      `Question Type: ${input.questionType}`,
      `Difficulty: ${input.difficultyLevel}`,
      `Learning Objective: ${input.learningObjectiveText}`,
      optionGuidance,
      `Previous Question (do NOT repeat wording): ${input.previousQuestionText}`,
      input.instructions ? `Author Feedback: ${input.instructions}` : '',
      `Source Text:\n${input.sourceText}`,
    ]
      .filter(Boolean)
      .join('\n');

    return { systemPrompt, userPrompt };
  }

  private extractJson(raw: string): SingleQuestionRegenOutput {
    const trimmed = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
      throw new InternalServerErrorException(
        'Failed to extract JSON object from LLM regeneration output',
      );
    }
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as SingleQuestionRegenOutput;
    } catch {
      throw new InternalServerErrorException(
        'LLM returned malformed JSON during single-question regeneration',
      );
    }
  }

  private validateOutput(
    questionType: string,
    output: SingleQuestionRegenOutput,
  ): void {
    if (!output.questionText || typeof output.questionText !== 'string') {
      throw new InternalServerErrorException('Regenerated output missing questionText');
    }

    if (questionType === QuestionType.MATCHING) {
      const m = output as RegeneratedMatchingResult;
      if (
        !Array.isArray(m.column_a_answers) ||
        !Array.isArray(m.column_b_answers) ||
        !Array.isArray(m.answers) ||
        m.answers.length < 2
      ) {
        throw new InternalServerErrorException(
          'Regenerated MATCHING output has invalid columns or pairs',
        );
      }
      return;
    }

    const mcq = output as RegeneratedMcqResult;
    if (!Array.isArray(mcq.answer) || mcq.answer.length < 2) {
      throw new InternalServerErrorException(
        'Regenerated MCQ output must contain at least 2 answer options',
      );
    }
    const correctCount = mcq.answer.filter((a) => Boolean(a.isCorrect)).length;
    if (correctCount < 1) {
      throw new InternalServerErrorException(
        'Regenerated MCQ output must contain at least 1 correct answer',
      );
    }
  }
}
