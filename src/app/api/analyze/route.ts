import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { anthropic, DEFAULT_GENERATION_CONFIG } from '@/lib/anthropic';
import { generateCodeReviewPrompt } from '@/prompts/codeReview';
import { checkRateLimit, incrementRateLimit, getClientIdentifier } from '@/lib/rate-limit';
import { SUPPORTED_LANGUAGES, MAX_CODE_LENGTH, AnalysisResponse } from '@/types';

// Reviews with extended thinking can take a while; give the function room to finish.
export const maxDuration = 60;

/**
 * POST /api/analyze
 * Analyzes code using Claude AI
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { code, language } = body;

    if (!code || typeof code !== 'string') {
      return NextResponse.json(
        { error: 'Code is required and must be a string' },
        { status: 400 }
      );
    }

    if (code.length > MAX_CODE_LENGTH) {
      return NextResponse.json(
        { error: `Code must be ${MAX_CODE_LENGTH} characters or less` },
        { status: 400 }
      );
    }

    if (code.trim().length === 0) {
      return NextResponse.json({ error: 'Code cannot be empty' }, { status: 400 });
    }

    if (!language || typeof language !== 'string') {
      return NextResponse.json(
        { error: 'Language is required and must be a string' },
        { status: 400 }
      );
    }

    // Check if language is supported
    const isValidLanguage = SUPPORTED_LANGUAGES.some((lang) => lang.value === language);
    if (!isValidLanguage) {
      return NextResponse.json(
        { error: 'Invalid language. Must be one of: ' + SUPPORTED_LANGUAGES.map((l) => l.value).join(', ') },
        { status: 400 }
      );
    }

    const clientId = getClientIdentifier(request.headers);
    const rateLimit = checkRateLimit(clientId);

    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: `Daily limit reached (${rateLimit.limit} reviews per day). Please try again tomorrow.`,
          limit: rateLimit.limit,
          remaining: 0,
        },
        { status: 429 }
      );
    }

    if (!process.env.ANTHROPIC_API_KEY) {
      console.error('ANTHROPIC_API_KEY is not set');
      return NextResponse.json(
        { error: 'Service configuration error. Please contact support.' },
        { status: 500 }
      );
    }

    const prompt = generateCodeReviewPrompt(code, language);

    let response;
    try {
      response = await anthropic.messages.create({
        ...DEFAULT_GENERATION_CONFIG,
        messages: [
          {
            role: 'user',
            content: prompt,
          },
        ],
      });
    } catch (error) {
      console.error('Anthropic API error:', error);
      const status = error instanceof Anthropic.APIError ? error.status : undefined;

      if (status === 401) {
        return NextResponse.json(
          { error: 'API authentication failed. Please contact support.' },
          { status: 500 }
        );
      }

      if (status === 429 || status === 529) {
        return NextResponse.json(
          { error: 'AI service is currently busy. Please try again in a moment.' },
          { status: 503 }
        );
      }

      return NextResponse.json(
        { error: 'Failed to analyze code. Please try again.' },
        { status: 500 }
      );
    }

    // Extract the text block (adaptive thinking puts a thinking block first)
    const content = response.content.find((block) => block.type === 'text');
    if (!content || content.type !== 'text') {
      throw new Error('Unexpected response type from Claude');
    }

    const analysisText = content.text;

    let analysis: AnalysisResponse;
    try {
      // Strip markdown fences if the model added them anyway
      const cleanedJson = analysisText
        .replace(/```json\n?/g, '')
        .replace(/```\n?/g, '')
        .trim();

      analysis = JSON.parse(cleanedJson);
    } catch {
      // Fall back to extracting the outermost JSON object from the text
      try {
        const jsonMatch = analysisText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          analysis = JSON.parse(jsonMatch[0]);
        } else {
          throw new Error('No JSON found in response');
        }
      } catch (retryError) {
        console.error('Failed to parse Claude response:', retryError, analysisText);
        return NextResponse.json(
          { error: 'Failed to parse AI response. Please try again.' },
          { status: 500 }
        );
      }
    }

    if (
      !analysis ||
      typeof analysis.overallScore !== 'number' ||
      !analysis.summary ||
      !analysis.categories
    ) {
      console.error('Invalid analysis structure:', analysis);
      return NextResponse.json(
        { error: 'Received invalid response from AI. Please try again.' },
        { status: 500 }
      );
    }

    // Only count successful analyses against the daily limit
    incrementRateLimit(clientId);

    return NextResponse.json(
      {
        ...analysis,
        rateLimit: {
          remaining: rateLimit.remaining,
          limit: rateLimit.limit,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('Unexpected error in analyze endpoint:', error);
    return NextResponse.json(
      { error: 'An unexpected error occurred. Please try again.' },
      { status: 500 }
    );
  }
}
