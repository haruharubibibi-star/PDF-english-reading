export const SRS_INTERVALS_DAYS = [1, 2, 4, 7, 15];
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 新收录语料的初始间隔重复状态。
 * nextReviewAt 默认设为收录时刻，方便用户当天立即进入【今日复习】巩固。
 */
export function createInitialSrs(now = Date.now()) {
  return {
    stage: 0,
    intervalDays: 0,
    easeFactor: 2.2,
    reviewCount: 0,
    lapseCount: 0,
    lastReviewedAt: null,
    nextReviewAt: now,
  };
}

export function isDueForReview(item, now = Date.now()) {
  const srs = item?.srs;
  if (!srs || typeof srs.nextReviewAt !== 'number') {
    return true;
  }
  return srs.nextReviewAt <= now;
}

/**
 * 预计算三个按钮对应的下一次间隔天数，用于按钮提示与实际调度保持完全一致。
 */
export function previewIntervals(item) {
  const srs = item?.srs || createInitialSrs();
  const stage = Math.max(0, Number(srs.stage) || 0);
  const ease = Math.max(1.3, Number(srs.easeFactor) || 2.2);

  // 忘记：重置阶段，1 天后再次复习（且本轮复习队列末尾会再出现一次）
  const againDays = SRS_INTERVALS_DAYS[0];

  // 模糊：略微回退阶段，保持较短巩固周期
  const hardStage = Math.max(0, stage - 1);
  const hardDays =
    stage <= 1
      ? SRS_INTERVALS_DAYS[0]
      : SRS_INTERVALS_DAYS[Math.min(hardStage, SRS_INTERVALS_DAYS.length - 1)];

  // 熟练：按 1 -> 2 -> 4 -> 7 -> 15 天递增，超过后按 SM-2 系数延长
  let goodDays;
  if (stage < SRS_INTERVALS_DAYS.length) {
    goodDays = SRS_INTERVALS_DAYS[stage];
  } else {
    const prev = Math.max(SRS_INTERVALS_DAYS[SRS_INTERVALS_DAYS.length - 1], srs.intervalDays || 15);
    goodDays = Math.min(180, Math.round(prev * ease));
  }

  return { againDays, hardDays, goodDays };
}

/**
 * 应用复习评分：'again'（忘记）| 'hard'（模糊）| 'good'（熟练）
 */
export function applyReviewRating(item, rating, now = Date.now()) {
  const prev = { ...createInitialSrs(now), ...(item?.srs || {}) };
  const { againDays, hardDays, goodDays } = previewIntervals(item);

  let nextStage = prev.stage;
  let nextIntervalDays = againDays;
  let nextEase = prev.easeFactor;
  let nextLapse = prev.lapseCount;

  if (rating === 'again') {
    nextStage = 0;
    nextIntervalDays = againDays;
    nextEase = Math.max(1.3, Number((prev.easeFactor - 0.2).toFixed(2)));
    nextLapse = prev.lapseCount + 1;
  } else if (rating === 'hard') {
    nextStage = Math.max(0, prev.stage - 1);
    nextIntervalDays = hardDays;
    nextEase = Math.max(1.3, Number((prev.easeFactor - 0.1).toFixed(2)));
  } else if (rating === 'good') {
    nextStage = prev.stage + 1;
    nextIntervalDays = goodDays;
    nextEase = Math.min(2.6, Number((prev.easeFactor + 0.05).toFixed(2)));
  } else {
    throw new Error(`Unknown review rating: ${rating}`);
  }

  return {
    stage: nextStage,
    intervalDays: nextIntervalDays,
    easeFactor: nextEase,
    reviewCount: prev.reviewCount + 1,
    lapseCount: nextLapse,
    lastReviewedAt: now,
    nextReviewAt: now + nextIntervalDays * DAY_MS,
  };
}

export function formatRelativeReviewTime(nextReviewAt, now = Date.now()) {
  if (!nextReviewAt || nextReviewAt <= now) {
    return '今日到期';
  }
  const diffMs = nextReviewAt - now;
  const hours = Math.ceil(diffMs / (60 * 60 * 1000));
  if (hours < 24) {
    return `${hours} 小时后`;
  }
  const days = Math.ceil(diffMs / DAY_MS);
  return `${days} 天后`;
}

export function getStageLabel(srs) {
  const stage = Number(srs?.stage) || 0;
  if (stage === 0) return '新收录';
  if (stage <= 2) return `巩固中 (${stage}/5)`;
  if (stage < 5) return `熟悉 (${stage}/5)`;
  return '已掌握';
}
