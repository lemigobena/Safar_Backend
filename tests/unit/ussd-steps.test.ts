import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseChoice,
  parseClock,
  parseDayMonth,
  UssdPrompt,
  UssdRetry,
  UssdSteps,
  UssdTooManyErrors,
} from '../../src/adapters/ussdSteps.js';

const TEST_TEXTS = { wrongChoice: 'Wrong choice. Try again.' };

describe('UssdSteps and input parsers', () => {
  describe('UssdSteps', () => {
    it('throws UssdPrompt with the prompt when no tokens remain', () => {
      const steps = new UssdSteps([], TEST_TEXTS);
      assert.throws(
        () => steps.ask('Choose:\n1. One\n2. Two', parseChoice(2)),
        (err: unknown) => err instanceof UssdPrompt && err.response === 'Choose:\n1. One\n2. Two',
      );
    });

    it('consumes tokens across consecutive questions and prompts on the next unanswered step', () => {
      const steps = new UssdSteps(['2', '1'], TEST_TEXTS);
      const first = steps.ask('First?', parseChoice(3));
      const second = steps.ask('Second?', parseChoice(3));
      assert.equal(first, 2);
      assert.equal(second, 1);

      assert.throws(
        () => steps.ask('Third?', parseChoice(3)),
        (err: unknown) => err instanceof UssdPrompt && err.response === 'Third?',
      );
    });

    it('skips wrong tokens, repeats with default wrongChoice when tokens end, and succeeds if a valid token follows', () => {
      const prompt = 'Which day?\n1. Today\n2. Tomorrow';

      const afterOneWrong = new UssdSteps(['9'], TEST_TEXTS);
      assert.throws(
        () => afterOneWrong.ask(prompt, parseChoice(2)),
        (err: unknown) =>
          err instanceof UssdPrompt &&
          err.response === `Wrong choice. Try again.\n${prompt}`,
      );

      const recoverAfterTwoWrong = new UssdSteps(['9', '0', '2', '1'], TEST_TEXTS);
      assert.equal(recoverAfterTwoWrong.ask(prompt, parseChoice(2)), 2);
      assert.equal(recoverAfterTwoWrong.ask('Next?', parseChoice(2)), 1);
    });

    it('uses a custom UssdRetry message when tokens run out after a retry', () => {
      const steps = new UssdSteps(['3002'], TEST_TEXTS);
      assert.throws(
        () => steps.ask('Type date', () => new UssdRetry('Wrong date. Must be within 60 days.')),
        (err: unknown) =>
          err instanceof UssdPrompt &&
          err.response === 'Wrong date. Must be within 60 days.\nType date',
      );
    });

    it('throws UssdTooManyErrors on the third consecutive wrong token for one question', () => {
      const steps = new UssdSteps(['x', 'y', 'z', '1'], TEST_TEXTS);
      assert.throws(
        () => steps.ask('Pick 1..2', parseChoice(2)),
        (err: unknown) => err instanceof UssdTooManyErrors,
      );
    });

    it('resets the wrong-token counter on each new question', () => {
      const steps = new UssdSteps(['9', '9', '1', '8', '8', '2'], TEST_TEXTS);
      assert.equal(steps.ask('Q1', parseChoice(2)), 1);
      assert.equal(steps.ask('Q2', parseChoice(2)), 2);
    });
  });

  describe('parseChoice', () => {
    const parse1to5 = parseChoice(5);

    it('accepts plain integers from 1 to max', () => {
      for (let i = 1; i <= 5; i += 1) {
        assert.equal(parse1to5(String(i)), i);
      }
    });

    it('returns UssdRetry for 0, out-of-range, leading zeros, whitespace, and non-digits', () => {
      for (const bad of ['0', '6', '01', '-1', '+1', '1.5', ' 1', '1 ', '', 'abc']) {
        assert.ok(
          parse1to5(bad) instanceof UssdRetry,
          `Expected UssdRetry for "${bad}"`,
        );
      }
    });
  });

  describe('parseClock', () => {
    it('parses valid 3- and 4-digit 24-hour times', () => {
      assert.deepEqual(parseClock('830'), { hour: 8, minute: 30 });
      assert.deepEqual(parseClock('0830'), { hour: 8, minute: 30 });
      assert.deepEqual(parseClock('1630'), { hour: 16, minute: 30 });
      assert.deepEqual(parseClock('000'), { hour: 0, minute: 0 });
      assert.deepEqual(parseClock('0000'), { hour: 0, minute: 0 });
      assert.deepEqual(parseClock('2359'), { hour: 23, minute: 59 });
    });

    it('returns null for invalid times', () => {
      for (const bad of ['2460', '2400', '1260', '9', 'abc', '08:30', '', ' 830', '830 ', '12345']) {
        assert.equal(parseClock(bad), null, `Expected null for "${bad}"`);
      }
    });
  });

  describe('parseDayMonth', () => {
    const todayEat = '2026-12-26';

    it('returns today when DDMM matches todayEat', () => {
      assert.equal(parseDayMonth('2612', todayEat), '2026-12-26');
    });

    it('rolls over to the next year when DDMM is earlier in the calendar year and within 60 days', () => {
      assert.equal(parseDayMonth('0501', todayEat), '2027-01-05');
    });

    it('accepts day 60 and rejects day 61 or dates further ahead', () => {
      assert.equal(parseDayMonth('2402', todayEat), '2027-02-24');
      assert.equal(parseDayMonth('2502', todayEat), null);
      assert.equal(parseDayMonth('2512', todayEat), null);
    });

    it('rejects impossible calendar dates such as 3002 and malformed inputs', () => {
      assert.equal(parseDayMonth('3002', todayEat), null);
      assert.equal(parseDayMonth('2902', '2027-02-01'), null);
      assert.equal(parseDayMonth('2902', '2028-02-01'), '2028-02-29');

      for (const bad of ['101', '12345', 'abcd', '0001', '3201', '0113', '']) {
        assert.equal(parseDayMonth(bad, todayEat), null, `Expected null for "${bad}"`);
      }
    });
  });
});
