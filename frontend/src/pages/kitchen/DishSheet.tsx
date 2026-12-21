import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, CSSProperties, FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import type {
  AiDishInput,
  Category,
  CreateDishInput,
  DishFieldsInput,
  DishIngredientInput,
  KitchenDish,
  MenuResponse,
  MenuSnapshot,
  RecipeSubmission
} from '../../types';
import {
  COLOR_PRESETS,
  MAX_CALORIES,
  MAX_DESCRIPTION,
  MAX_DIFFICULTY,
  MAX_DISH_EMOJI,
  MAX_DISH_NAME,
  MAX_INGREDIENT_AMOUNT,
  MAX_INGREDIENT_NAME,
  MAX_INGREDIENTS,
  MAX_MINUTES,
  MAX_STEPS,
  MAX_STEP_LENGTH,
  MAX_TAG,
  QUICK_EMOJI
} from './constants';
import {
  describeError,
  isAbortError,
  isMissingOrConflictError,
  safeColors,
  sameColors
} from './format';
import { trapTabKey, useDialogMount, useEscapeKey } from './hooks';
import { IMAGE_ACCEPT, prepareDishImage } from './image';
import { DefaultDishCover } from './DefaultDishCover';
import { Icon } from './icons';
import type { AiStatusState, ConfirmOptions } from './types';

interface IngredientDraft {
  name: string;
  amount: string;
}

interface AiFeedback {
  type: 'success' | 'error';
  message: string;
}

export interface DishSheetProps {
  dish: KitchenDish | null;
  /** 从分享菜谱进入时，用它预填表单；保存创建菜品时会同时把分享标记为已上架。 */
  submission?: RecipeSubmission | null;
  categories: Category[];
  aiStatus: AiStatusState;
  onRefreshAiStatus: () => void;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  onClose: () => void;
  onSaved: (
    menu: MenuSnapshot,
    name: string,
    wasEdit: boolean,
    serverTime?: string
  ) => void;
  onSyncMenu: () => void;
  /** 上层确认框打开时暂停本表单的 Esc 处理。 */
  suspended?: boolean;
}

const AI_TIMEOUT_MS = 25000;

function initialIngredients(dish: KitchenDish | null): IngredientDraft[] {
  if (!dish || !Array.isArray(dish.ingredients)) return [];
  return dish.ingredients.map((item) => ({
    name: typeof item?.name === 'string' ? item.name : '',
    amount: typeof item?.amount === 'string' ? item.amount : ''
  }));
}

function initialSteps(dish: KitchenDish | null): string[] {
  if (!dish || !Array.isArray(dish.steps)) return [];
  return dish.steps.filter((step): step is string => typeof step === 'string');
}

function submissionAsDish(submission: RecipeSubmission): KitchenDish {
  return {
    id: `submission_${submission.id}`,
    name: submission.name,
    emoji: submission.emoji || '🍽️',
    category: submission.category ?? '',
    description: submission.description,
    tag: submission.tag,
    minutes: submission.minutes,
    difficulty: submission.difficulty || '简单',
    colors: [...submission.colors],
    image: null,
    ingredients: submission.ingredients.map((item) => ({ ...item })),
    calories: submission.calories,
    steps: [...submission.steps]
  };
}

function errorFieldId(element: HTMLElement | null): void {
  if (element) {
    try {
      element.focus();
    } catch {
      // 忽略聚焦失败。
    }
  }
}

export function DishSheet({
  dish,
  submission = null,
  categories,
  aiStatus,
  onRefreshAiStatus,
  askConfirm,
  onClose,
  onSaved,
  onSyncMenu,
  suspended = false
}: DishSheetProps) {
  const isEdit = dish !== null;
  const isReview = !isEdit && submission !== null;
  const draftDish = dish ?? (submission ? submissionAsDish(submission) : null);
  const originalImage = typeof dish?.image === 'string' && dish.image ? dish.image : null;

  const [name, setName] = useState(draftDish?.name ?? '');
  const [emoji, setEmoji] = useState(draftDish?.emoji ?? '');
  const [category, setCategory] = useState(() => {
    const current = draftDish?.category ?? '';
    if (current && categories.some((item) => item.id === current)) return current;
    // 新增时默认第一个分类；编辑时如果原分类已不存在，留给用户重新选择。
    if (dish) return '';
    return categories[0]?.id ?? '';
  });
  const [description, setDescription] = useState(draftDish?.description ?? '');
  const [tag, setTag] = useState(draftDish?.tag ?? '');
  const [minutes, setMinutes] = useState(String(draftDish?.minutes ?? 10));
  const [difficulty, setDifficulty] = useState(draftDish?.difficulty || '简单');
  const [colors, setColors] = useState<[string, string]>(() => safeColors(draftDish?.colors));
  const [ingredients, setIngredients] = useState<IngredientDraft[]>(() =>
    initialIngredients(draftDish)
  );
  const [steps, setSteps] = useState<string[]>(() => initialSteps(draftDish));
  const [calories, setCalories] = useState(
    draftDish?.calories === null || draftDish?.calories === undefined
      ? ''
      : String(draftDish.calories)
  );

  const [imageMode, setImageMode] = useState<'keep' | 'remove'>('keep');
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState('');
  const [previewFailed, setPreviewFailed] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<AiFeedback | null>(null);

  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const overlayPointerDownRef = useRef(false);
  const overlayPointerUpRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const aliveRef = useRef(true);
  const submittingRef = useRef(false);
  const imageBusyRef = useRef(false);
  const aiGeneratingRef = useRef(false);
  const aiAbortRef = useRef<AbortController | null>(null);

  const previewImage = pendingImage ?? (imageMode === 'remove' ? null : originalImage);
  const hasDetails =
    description.trim() !== '' ||
    ingredients.some((item) => item.name.trim() !== '' || item.amount.trim() !== '') ||
    calories.trim() !== '' ||
    steps.some((step) => step.trim() !== '');
  const aiData = aiStatus.data;
  const aiReady =
    !aiStatus.loading &&
    !aiStatus.error &&
    aiData !== null &&
    aiData.enabled &&
    aiData.configured;
  const trimmedName = name.trim();
  const activePreset = COLOR_PRESETS.find((preset) => sameColors(preset.colors, colors));

  let aiHint = '';
  let aiHintError = false;
  if (aiStatus.loading) {
    aiHint = '正在检查 AI 服务…';
  } else if (aiStatus.error) {
    aiHint = 'AI 状态读取失败，请手动填写。';
    aiHintError = true;
  } else if (!aiData) {
    aiHint = 'AI 暂不可用，请手动填写。';
    aiHintError = true;
  } else if (!aiData.configured) {
    aiHint = 'AI 暂不可用：未配置 API Key，请手动填写。';
    aiHintError = true;
  } else if (!aiData.enabled) {
    aiHint = 'AI 暂不可用：功能未启用，请手动填写。';
    aiHintError = true;
  } else if (!trimmedName) {
    aiHint = '填写菜名后即可使用 AI 生成。';
  } else {
    aiHint = 'AI 可用，生成后请检查再保存。';
  }

  let imageStateText = '';
  if (imageBusy) {
    imageStateText = '正在处理图片…';
  } else if (previewFailed) {
    imageStateText = '图片加载失败';
  } else if (pendingImage) {
    imageStateText = '新图片待保存';
  } else if (originalImage && imageMode === 'remove') {
    imageStateText = '保存后移除图片';
  }

  useDialogMount(dialogRef);
  useEscapeKey(!suspended, (event) => {
    if (submittingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  });

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      aiAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setPreviewFailed(false);
  }, [previewImage]);

  const close = () => {
    if (submittingRef.current) return;
    onClose();
  };

  const fail = (message: string, fieldId?: string) => {
    setError(message);
    if (fieldId) errorFieldId(document.getElementById(fieldId));
  };

  const updateIngredient = (
    index: number,
    field: keyof IngredientDraft,
    value: string
  ) => {
    setIngredients((current) =>
      current.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item
      )
    );
  };

  const addIngredient = () => {
    if (submitting || ingredients.length >= MAX_INGREDIENTS) return;
    setIngredients((current) => [...current, { name: '', amount: '' }]);
  };

  const removeIngredient = (index: number) => {
    if (submitting) return;
    setIngredients((current) => current.filter((_, itemIndex) => itemIndex !== index));
  };

  const updateStep = (index: number, value: string) => {
    setSteps((current) =>
      current.map((step, stepIndex) => (stepIndex === index ? value : step))
    );
  };

  const addStep = () => {
    if (submitting || steps.length >= MAX_STEPS) return;
    setSteps((current) => [...current, '']);
  };

  const removeStep = (index: number) => {
    if (submitting) return;
    setSteps((current) => current.filter((_, stepIndex) => stepIndex !== index));
  };

  const moveStep = (index: number, delta: number) => {
    if (submitting) return;
    setSteps((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const handleRemoveImage = () => {
    if (submittingRef.current || imageBusyRef.current) return;
    setPendingImage(null);
    setImageError('');
    setPreviewFailed(false);
    setImageMode(originalImage ? 'remove' : 'keep');
  };

  const handleRestoreImage = () => {
    if (submittingRef.current || imageBusyRef.current) return;
    setPendingImage(null);
    setImageError('');
    setPreviewFailed(false);
    setImageMode('keep');
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;
    if (submittingRef.current || imageBusyRef.current) return;

    imageBusyRef.current = true;
    setImageBusy(true);
    setImageError('');
    try {
      const dataUrl = await prepareDishImage(file);
      if (!aliveRef.current) return;
      setPendingImage(dataUrl);
      setImageMode('keep');
    } catch (prepareError) {
      if (!aliveRef.current) return;
      setImageError(describeError(prepareError, '图片处理失败，请换一张图片再试。'));
    } finally {
      if (aliveRef.current) {
        imageBusyRef.current = false;
        setImageBusy(false);
      }
    }
  };

  const handleGenerateAi = async () => {
    if (
      !aiReady ||
      aiGeneratingRef.current ||
      submittingRef.current ||
      !trimmedName
    ) {
      return;
    }

    if (hasDetails) {
      const confirmed = await askConfirm({
        title: '覆盖现有菜品资料？',
        text: 'AI 会重新生成简介、配料、热量和做法，并覆盖当前内容。不会自动保存。',
        okText: '继续生成',
        cancelText: '保留现有',
        danger: false
      });
      if (!confirmed) return;
    }

    if (!aliveRef.current || submittingRef.current || aiGeneratingRef.current) return;

    const controller = new AbortController();
    aiAbortRef.current = controller;
    aiGeneratingRef.current = true;
    setAiGenerating(true);
    setAiFeedback(null);
    const timeout = window.setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

    try {
      const categoryName =
        categories.find((item) => item.id === category)?.name ?? '';
      const minutesValue = Number(minutes.trim());
      const input: AiDishInput = {
        name: trimmedName,
        description: description.trim(),
        categoryName,
        tag: tag.trim(),
        difficulty: difficulty.trim() || '简单'
      };
      if (
        minutes.trim() !== '' &&
        Number.isInteger(minutesValue) &&
        minutesValue >= 1 &&
        minutesValue <= MAX_MINUTES
      ) {
        input.minutes = minutesValue;
      }

      const result = await api.generateDishDetails(input, {
        signal: controller.signal
      });
      if (!aliveRef.current) return;
      if (
        typeof result.description !== 'string' ||
        !Array.isArray(result.ingredients) ||
        typeof result.calories !== 'number' ||
        !Array.isArray(result.steps)
      ) {
        throw new Error('AI 返回内容格式不正确，当前表单内容已保留。');
      }

      setDescription(result.description);
      setIngredients(
        result.ingredients.map((item) => ({
          name: typeof item.name === 'string' ? item.name : '',
          amount: typeof item.amount === 'string' ? item.amount : ''
        }))
      );
      setSteps(result.steps.map((step) => String(step)));
      setCalories(String(result.calories));
      setError('');
      setAiFeedback({
        type: 'success',
        message: 'AI 已生成简介、配料、热量和做法。'
      });
    } catch (generateError) {
      if (!aliveRef.current) return;
      if (isAbortError(generateError)) {
        setAiFeedback({
          type: 'error',
          message: 'AI 生成超时或已取消，当前表单内容已保留，请稍后重试或手动填写。'
        });
      } else {
        setAiFeedback({
          type: 'error',
          message: describeError(
            generateError,
            'AI 生成失败，当前表单内容已保留，请稍后重试或手动填写。'
          )
        });
        if (
          generateError instanceof ApiError &&
          (generateError.code === 'AI_NOT_CONFIGURED' ||
            generateError.code === 'AI_DISABLED')
        ) {
          onRefreshAiStatus();
        }
      }
    } finally {
      window.clearTimeout(timeout);
      if (aiAbortRef.current === controller) aiAbortRef.current = null;
      if (aliveRef.current) {
        aiGeneratingRef.current = false;
        setAiGenerating(false);
      }
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current || imageBusyRef.current || aiGeneratingRef.current) return;

    if (!trimmedName) return fail('请填写菜名。', 'dishName');
    if (trimmedName.length > MAX_DISH_NAME) {
      return fail(`菜名最多 ${MAX_DISH_NAME} 个字。`, 'dishName');
    }

    const trimmedEmoji = emoji.trim();
    if (trimmedEmoji.length > MAX_DISH_EMOJI) {
      return fail(`表情符号最多 ${MAX_DISH_EMOJI} 个字。`, 'dishEmoji');
    }

    if (!category) return fail('请选择分类。', 'dishCategory');
    if (!categories.some((item) => item.id === category)) {
      return fail('所选分类已经不存在，请重新选择。', 'dishCategory');
    }

    const trimmedDescription = description.trim();
    if (trimmedDescription.length > MAX_DESCRIPTION) {
      return fail(`简介最多 ${MAX_DESCRIPTION} 个字。`, 'dishDescription');
    }

    const trimmedTag = tag.trim();
    if (trimmedTag.length > MAX_TAG) {
      return fail(`标签最多 ${MAX_TAG} 个字。`, 'dishTag');
    }

    const minutesText = minutes.trim();
    const minutesValue = Number(minutesText);
    if (
      !minutesText ||
      !Number.isInteger(minutesValue) ||
      minutesValue < 1 ||
      minutesValue > MAX_MINUTES
    ) {
      return fail(`做菜时间需要是 1 到 ${MAX_MINUTES} 之间的整数分钟。`, 'dishMinutes');
    }

    const trimmedDifficulty = difficulty.trim();
    if (trimmedDifficulty.length > MAX_DIFFICULTY) {
      return fail(`难度最多 ${MAX_DIFFICULTY} 个字。`, 'dishDifficulty');
    }

    const cleanedIngredients: DishIngredientInput[] = [];
    for (let index = 0; index < ingredients.length; index += 1) {
      const itemName = ingredients[index].name.trim();
      const itemAmount = ingredients[index].amount.trim();
      if (!itemName && !itemAmount) continue;
      if (!itemName) {
        return fail(
          `第 ${index + 1} 项配料还没有填写名称。`,
          `dish-ingredient-name-${index}`
        );
      }
      if (itemName.length > MAX_INGREDIENT_NAME) {
        return fail(
          `第 ${index + 1} 项配料名称最多 ${MAX_INGREDIENT_NAME} 个字。`,
          `dish-ingredient-name-${index}`
        );
      }
      if (itemAmount.length > MAX_INGREDIENT_AMOUNT) {
        return fail(
          `第 ${index + 1} 项配料用量最多 ${MAX_INGREDIENT_AMOUNT} 个字。`,
          `dish-ingredient-amount-${index}`
        );
      }
      cleanedIngredients.push({ name: itemName, amount: itemAmount });
    }
    if (cleanedIngredients.length > MAX_INGREDIENTS) {
      return fail(`配料最多 ${MAX_INGREDIENTS} 项。`, 'dishIngredientsLabel');
    }

    const caloriesText = calories.trim();
    let caloriesValue: number | null = null;
    if (caloriesText !== '') {
      const numericCalories = Number(caloriesText);
      if (
        !Number.isInteger(numericCalories) ||
        numericCalories < 0 ||
        numericCalories > MAX_CALORIES
      ) {
        return fail(
          `热量需要是 0 到 ${MAX_CALORIES} 之间的整数（千卡/份），未知请留空。`,
          'dishCalories'
        );
      }
      caloriesValue = numericCalories;
    }

    const cleanedSteps: string[] = [];
    for (let index = 0; index < steps.length; index += 1) {
      const stepText = steps[index].trim();
      if (!stepText) continue;
      if (stepText.length > MAX_STEP_LENGTH) {
        return fail(
          `第 ${index + 1} 步做法最多 ${MAX_STEP_LENGTH} 个字。`,
          `dish-step-${index}`
        );
      }
      cleanedSteps.push(stepText);
    }
    if (cleanedSteps.length > MAX_STEPS) {
      return fail(`做法最多 ${MAX_STEPS} 步。`, 'dishStepsLabel');
    }

    const fields: DishFieldsInput = {
      name: trimmedName,
      emoji: trimmedEmoji,
      category,
      description: trimmedDescription,
      tag: trimmedTag,
      minutes: minutesValue,
      difficulty: trimmedDifficulty || '简单',
      colors,
      ingredients: cleanedIngredients,
      calories: caloriesValue,
      steps: cleanedSteps
    };
    if (pendingImage) {
      fields.imageData = pendingImage;
    } else if (imageMode === 'remove' && originalImage) {
      fields.removeImage = true;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      let result: MenuResponse;
      if (isEdit && dish) {
        result = await api.updateDish(dish.id, fields);
      } else {
        const createInput = {
          ...fields,
          name: trimmedName,
          category
        } as CreateDishInput;
        if (submission) createInput.recipeSubmissionId = submission.id;
        result = await api.createDish(createInput);
      }
      onSaved(result, trimmedName, isEdit, result.serverTime);
    } catch (submitError) {
      submittingRef.current = false;
      setSubmitting(false);
      setError(describeError(submitError, '保存失败，请再试一次。'));
      if (
        isMissingOrConflictError(submitError) ||
        (submitError instanceof ApiError &&
          (submitError.code === 'CATEGORY_NOT_FOUND' ||
            submitError.code === 'DISH_NOT_FOUND'))
      ) {
        onSyncMenu();
      }
    }
  };

  return (
    <div
      className="k-sheet-overlay"
      ref={overlayRef}
      onMouseDown={(event) => {
        overlayPointerDownRef.current = event.target === overlayRef.current;
      }}
      onMouseUp={(event) => {
        overlayPointerUpRef.current = event.target === overlayRef.current;
      }}
      onClick={(event) => {
        const closeFromBackdrop =
          overlayPointerDownRef.current &&
          overlayPointerUpRef.current &&
          event.target === overlayRef.current;
        overlayPointerDownRef.current = false;
        overlayPointerUpRef.current = false;
        if (closeFromBackdrop) close();
      }}
    >
      <div
        className="k-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheetTitle"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={(event) => trapTabKey(event, dialogRef.current)}
        data-testid="dish-sheet"
      >
        <div className="k-sheet-head">
          <div>
            <h2 id="sheetTitle">
              {isEdit ? '编辑菜品' : isReview ? '审核菜谱' : '新增菜品'}
            </h2>
            {submission ? (
              <p>
                来自 {submission.sourceSite || '网页'} 的分享，保存后即上架。
              </p>
            ) : null}
          </div>
          <button
            className="k-sheet-close"
            type="button"
            onClick={close}
            aria-label="关闭"
            disabled={submitting}
            data-action="close-sheet"
            data-testid="dish-sheet-close"
          >
            <Icon name="close" />
          </button>
        </div>

        <form
          className="k-sheet-form"
          id="dishForm"
          onSubmit={handleSubmit}
          noValidate
          aria-busy={submitting || imageBusy || aiGenerating}
          data-testid="dish-form"
        >
          <div className="k-sheet-body">
            {submission ? (
              <div className="k-review-origin" data-testid="dish-review-origin">
                <div className="k-review-origin-head">
                  <Icon name="inbox" />
                  <strong>{submission.sourceSite || '网页'} · 分享菜谱</strong>
                </div>
                {submission.sourceTitle ? (
                  <p className="k-review-origin-title">{submission.sourceTitle}</p>
                ) : null}
                {submission.importWarning ? (
                  <p className="k-review-origin-warning">
                    {submission.importWarning}
                  </p>
                ) : null}
                {submission.userNote ? (
                  <p>点餐方备注：{submission.userNote}</p>
                ) : null}
              </div>
            ) : null}

            <div className="k-field">
              <label className="k-label" htmlFor="dishName">
                菜名
              </label>
              <input
                className="k-input"
                id="dishName"
                name="name"
                type="text"
                maxLength={MAX_DISH_NAME}
                required
                autoComplete="off"
                placeholder="比如：番茄牛腩煲"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={submitting}
                data-testid="dish-name-input"
              />
            </div>

            <div className="k-field">
              <span className="k-label">
                封面图片
              </span>
              <div className="k-image-widget">
                <div className="k-image-preview" data-testid="dish-image-preview">
                  {previewImage && !previewFailed ? (
                    <img
                      src={previewImage}
                      alt={`${trimmedName || '菜品'} 的封面预览`}
                      onError={() => setPreviewFailed(true)}
                    />
                  ) : (
                    <DefaultDishCover
                      emoji={emoji.trim() || '🍽️'}
                      colors={colors}
                      alt={`${trimmedName || '菜品'} 的默认封面`}
                    />
                  )}
                </div>
                <div className="k-image-side">
                  <input
                    ref={fileInputRef}
                    className="k-sr-only"
                    type="file"
                    accept={IMAGE_ACCEPT}
                    tabIndex={-1}
                    onChange={handleFileChange}
                    disabled={submitting || imageBusy}
                    aria-label="选择菜品图片"
                    data-testid="dish-image-input"
                  />
                  <div className="k-image-actions">
                    <button
                      className="k-btn k-btn-ghost k-btn-sm"
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={submitting || imageBusy}
                      data-testid="dish-image-pick"
                    >
                      {imageBusy ? (
                        <span className="k-spinner k-spinner-sm" aria-hidden="true" />
                      ) : (
                        <Icon name="upload" />
                      )}
                      {imageBusy
                        ? '处理中…'
                        : previewImage
                          ? '替换图片'
                          : '选择图片'}
                    </button>
                    {pendingImage || (originalImage && imageMode !== 'remove') ? (
                      <button
                        className="k-btn k-btn-danger-ghost k-btn-sm"
                        type="button"
                        onClick={handleRemoveImage}
                        disabled={submitting || imageBusy}
                        data-testid="dish-image-remove"
                      >
                        <Icon name="trash" /> 移除图片
                      </button>
                    ) : null}
                    {!pendingImage && originalImage && imageMode === 'remove' ? (
                      <button
                        className="k-btn k-btn-ghost k-btn-sm"
                        type="button"
                        onClick={handleRestoreImage}
                        disabled={submitting || imageBusy}
                        data-testid="dish-image-restore"
                      >
                        撤销移除
                      </button>
                    ) : null}
                  </div>
                  {imageStateText ? (
                    <p
                      className={`k-image-state${
                        imageBusy || pendingImage ? ' is-pending' : ''
                      }`}
                      data-testid="dish-image-state"
                    >
                      {imageStateText}
                    </p>
                  ) : null}
                </div>
              </div>
              {imageError ? (
                <div
                  className="k-form-error"
                  role="alert"
                  data-testid="dish-image-error"
                >
                  {imageError}
                </div>
              ) : null}
            </div>

            <div className="k-field-row">
              <div className="k-field">
                <label className="k-label" htmlFor="dishEmoji">
                  表情符号
                </label>
                <input
                  className="k-input"
                  id="dishEmoji"
                  name="emoji"
                  type="text"
                  maxLength={MAX_DISH_EMOJI}
                  autoComplete="off"
                  placeholder="🍅"
                  value={emoji}
                  onChange={(event) => setEmoji(event.target.value)}
                  disabled={submitting}
                  data-testid="dish-emoji-input"
                />
                <div className="k-emoji-quick" role="group" aria-label="常用表情">
                  {QUICK_EMOJI.map((item, index) => (
                    <button
                      className="k-emoji-chip"
                      key={item}
                      type="button"
                      onClick={() => setEmoji(item)}
                      aria-label={`使用表情 ${item}`}
                      disabled={submitting}
                      data-action="pick-emoji"
                      data-emoji={item}
                      data-testid={`dish-emoji-quick-${index}`}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </div>
              <div className="k-field">
                <label className="k-label" htmlFor="dishCategory">
                  分类
                </label>
                <select
                  className="k-select"
                  id="dishCategory"
                  name="category"
                  required
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  disabled={submitting}
                  data-testid="dish-category-select"
                >
                  {!categories.some((item) => item.id === category) ? (
                    <option value="">请选择分类</option>
                  ) : null}
                  {categories.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.emoji || '🍽️'} {item.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="k-field">
              <label className="k-label" htmlFor="dishTag">
                标签
              </label>
              <input
                className="k-input"
                id="dishTag"
                name="tag"
                type="text"
                maxLength={MAX_TAG}
                autoComplete="off"
                placeholder="比如：大厨拿手 / 快手"
                value={tag}
                onChange={(event) => setTag(event.target.value)}
                disabled={submitting}
                data-testid="dish-tag-input"
              />
            </div>

            <div className="k-field-row">
              <div className="k-field">
                <label className="k-label" htmlFor="dishMinutes">
                  做菜时间
                </label>
                <div className="k-input-affix">
                  <input
                    className="k-input"
                    id="dishMinutes"
                    name="minutes"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max={MAX_MINUTES}
                    step="1"
                    value={minutes}
                    onChange={(event) => setMinutes(event.target.value)}
                    disabled={submitting}
                    data-testid="dish-minutes-input"
                  />
                  <span>分钟</span>
                </div>
              </div>
              <div className="k-field">
                <label className="k-label" htmlFor="dishDifficulty">
                  难度
                </label>
                <input
                  className="k-input"
                  id="dishDifficulty"
                  name="difficulty"
                  type="text"
                  maxLength={MAX_DIFFICULTY}
                  list="difficultyOptions"
                  autoComplete="off"
                  placeholder="简单"
                  value={difficulty}
                  onChange={(event) => setDifficulty(event.target.value)}
                  disabled={submitting}
                  data-testid="dish-difficulty-input"
                />
                <datalist id="difficultyOptions">
                  <option value="简单" />
                  <option value="进阶" />
                  <option value="大厨" />
                </datalist>
              </div>
            </div>

            <div className="k-field">
              <span className="k-label" id="dishColorLabel">
                配色
              </span>
              <div className="k-color-preview" aria-live="polite">
                <span
                  className="k-color-preview-art"
                  style={
                    {
                      '--sw-a': colors[0],
                      '--sw-b': colors[1]
                    } as CSSProperties
                  }
                  aria-hidden="true"
                >
                  <span>{emoji.trim() || '🍽️'}</span>
                </span>
                <span className="k-color-preview-text">
                  <strong>
                    {activePreset
                      ? activePreset.name
                      : isEdit
                        ? '当前配色'
                        : COLOR_PRESETS[0].name}
                  </strong>
                  <br />
                  <span>
                    {colors[0]} → {colors[1]}
                  </span>
                </span>
              </div>
              <div
                className="k-color-grid"
                role="group"
                aria-labelledby="dishColorLabel"
              >
                {COLOR_PRESETS.map((preset, index) => {
                  const active = sameColors(preset.colors, colors);
                  return (
                    <button
                      className={`k-color-option${active ? ' is-active' : ''}`}
                      key={preset.name}
                      type="button"
                      onClick={() => setColors([preset.colors[0], preset.colors[1]])}
                      aria-pressed={active}
                      disabled={submitting}
                      data-action="pick-color"
                      data-index={index}
                      data-testid={`dish-color-${index}`}
                    >
                      <span
                        className="k-color-swatch"
                        style={
                          {
                            '--sw-a': preset.colors[0],
                            '--sw-b': preset.colors[1]
                          } as CSSProperties
                        }
                        aria-hidden="true"
                      />
                      <span className="k-color-name">{preset.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="k-form-section" aria-labelledby="dishDetailsTitle">
              <div className="k-form-section-head">
                <div>
                  <span className="k-form-section-title" id="dishDetailsTitle">
                    简介、配料、热量与做法
                  </span>
                </div>
                <div className="k-ai-panel">
                  <button
                    className="k-btn k-btn-ghost k-btn-sm"
                    type="button"
                    onClick={() => void handleGenerateAi()}
                    disabled={!aiReady || aiGenerating || submitting || !trimmedName}
                    aria-busy={aiGenerating}
                    aria-describedby={aiHintError ? 'dishAiStatus' : undefined}
                    title={
                      aiGenerating
                        ? 'AI 正在生成菜品资料'
                        : !aiReady
                          ? aiHint
                          : !trimmedName
                            ? '填写菜名后即可使用 AI 生成'
                            : undefined
                    }
                    data-testid="dish-ai-button"
                  >
                    {aiGenerating ? (
                      <span className="k-spinner k-spinner-sm" aria-hidden="true" />
                    ) : (
                      <Icon name="sparkles" />
                    )}
                    {aiGenerating ? 'AI 生成中…' : 'AI 生成菜品资料'}
                  </button>
                  {aiHintError ? (
                    <p
                      className="k-ai-status is-error"
                      id="dishAiStatus"
                      title={aiStatus.error ?? undefined}
                      data-testid="dish-ai-status"
                    >
                      {aiHint}
                    </p>
                  ) : null}
                  {aiStatus.error ? (
                    <button
                      className="k-text-btn"
                      type="button"
                      onClick={onRefreshAiStatus}
                      disabled={aiStatus.loading || submitting}
                      data-testid="dish-ai-retry"
                    >
                      重新检查 AI 状态
                    </button>
                  ) : null}
                </div>
              </div>

              {aiFeedback ? (
                <div
                  className={`k-notice${
                    aiFeedback.type === 'success' ? ' is-success' : ''
                  }`}
                  role={aiFeedback.type === 'error' ? 'alert' : 'status'}
                  data-testid="dish-ai-feedback"
                >
                  <Icon name={aiFeedback.type === 'success' ? 'check' : 'info'} />
                  <span>{aiFeedback.message}</span>
                </div>
              ) : null}

              <div className="k-field">
                <label className="k-label" htmlFor="dishDescription">
                  简介
                </label>
                <textarea
                  className="k-textarea"
                  id="dishDescription"
                  name="description"
                  maxLength={MAX_DESCRIPTION}
                  placeholder="用一两句话介绍这道菜的口味和特点"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  disabled={submitting}
                  data-testid="dish-description-input"
                />
              </div>

              <div className="k-field">
                <span className="k-label" id="dishIngredientsLabel">
                  配料
                </span>
                <div
                  className="k-ingredient-rows"
                  role="group"
                  aria-labelledby="dishIngredientsLabel"
                >
                  {ingredients.length === 0 ? null : (
                    ingredients.map((item, index) => (
                      <div className="k-ingredient-row" key={index}>
                        <input
                          className="k-input"
                          id={`dish-ingredient-name-${index}`}
                          type="text"
                          maxLength={MAX_INGREDIENT_NAME}
                          autoComplete="off"
                          placeholder={`配料 ${index + 1} 名称`}
                          aria-label={`第 ${index + 1} 项配料名称`}
                          value={item.name}
                          onChange={(event) =>
                            updateIngredient(index, 'name', event.target.value)
                          }
                          disabled={submitting}
                          data-testid={`dish-ingredient-name-${index}`}
                        />
                        <input
                          className="k-input"
                          id={`dish-ingredient-amount-${index}`}
                          type="text"
                          maxLength={MAX_INGREDIENT_AMOUNT}
                          autoComplete="off"
                          placeholder="用量，如 300g"
                          aria-label={`第 ${index + 1} 项配料用量`}
                          value={item.amount}
                          onChange={(event) =>
                            updateIngredient(index, 'amount', event.target.value)
                          }
                          disabled={submitting}
                          data-testid={`dish-ingredient-amount-${index}`}
                        />
                        <button
                          className="k-icon-btn k-icon-btn-danger"
                          type="button"
                          onClick={() => removeIngredient(index)}
                          disabled={submitting}
                          aria-label={`删除第 ${index + 1} 项配料`}
                          title="删除配料"
                          data-testid={`dish-ingredient-remove-${index}`}
                        >
                          <Icon name="trash" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
                <button
                  className="k-btn k-btn-ghost k-btn-sm k-inline-add"
                  type="button"
                  onClick={addIngredient}
                  disabled={submitting || ingredients.length >= MAX_INGREDIENTS}
                  data-testid="dish-add-ingredient"
                >
                  <Icon name="plus" /> 添加配料
                </button>
              </div>

              <div className="k-field k-calories-field">
                <label className="k-label" htmlFor="dishCalories">
                  热量
                </label>
                <div className="k-input-affix">
                  <input
                    className="k-input"
                    id="dishCalories"
                    type="number"
                    inputMode="numeric"
                    min="0"
                    max={MAX_CALORIES}
                    step="1"
                    placeholder="比如：520"
                    value={calories}
                    onChange={(event) => setCalories(event.target.value)}
                    disabled={submitting}
                    data-testid="dish-calories-input"
                  />
                  <span>千卡/份</span>
                </div>
              </div>

              <div className="k-field">
                <span className="k-label" id="dishStepsLabel">
                  做法
                </span>
                <div
                  className="k-step-rows"
                  role="group"
                  aria-labelledby="dishStepsLabel"
                >
                  {steps.length === 0
                    ? null
                    : steps.map((step, index) => (
                        <div className="k-step-row" key={index}>
                          <span className="k-step-index" aria-hidden="true">
                            {index + 1}
                          </span>
                          <div className="k-step-main">
                            <textarea
                              className="k-textarea k-step-input"
                              id={`dish-step-${index}`}
                              rows={2}
                              maxLength={MAX_STEP_LENGTH}
                              placeholder={`第 ${index + 1} 步怎么做？`}
                              aria-label={`第 ${index + 1} 步做法`}
                              value={step}
                              onChange={(event) => updateStep(index, event.target.value)}
                              disabled={submitting}
                              data-testid={`dish-step-input-${index}`}
                            />
                            <div className="k-step-actions">
                              <button
                                className="k-icon-btn"
                                type="button"
                                onClick={() => moveStep(index, -1)}
                                disabled={submitting || index === 0}
                                aria-label={`上移第 ${index + 1} 步`}
                                title="上移"
                                data-testid={`dish-step-up-${index}`}
                              >
                                <Icon name="up" />
                              </button>
                              <button
                                className="k-icon-btn"
                                type="button"
                                onClick={() => moveStep(index, 1)}
                                disabled={submitting || index === steps.length - 1}
                                aria-label={`下移第 ${index + 1} 步`}
                                title="下移"
                                data-testid={`dish-step-down-${index}`}
                              >
                                <Icon name="down" />
                              </button>
                              <button
                                className="k-icon-btn k-icon-btn-danger"
                                type="button"
                                onClick={() => removeStep(index)}
                                disabled={submitting}
                                aria-label={`删除第 ${index + 1} 步做法`}
                                title="删除步骤"
                                data-testid={`dish-step-remove-${index}`}
                              >
                                <Icon name="trash" />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                </div>
                <button
                  className="k-btn k-btn-ghost k-btn-sm k-inline-add"
                  type="button"
                  onClick={addStep}
                  disabled={submitting || steps.length >= MAX_STEPS}
                  data-testid="dish-add-step"
                >
                  <Icon name="plus" /> 添加步骤
                </button>
              </div>

            </div>

            {error ? (
              <div
                className="k-form-error"
                id="sheetError"
                role="alert"
                data-testid="dish-form-error"
              >
                {error}
              </div>
            ) : null}
          </div>

          <div className="k-sheet-foot">
            <button
              className="k-btn k-btn-ghost"
              type="button"
              onClick={close}
              disabled={submitting}
              data-action="close-sheet"
              data-testid="dish-sheet-cancel"
            >
              取消
            </button>
            <button
              className="k-btn k-btn-primary"
              type="submit"
              disabled={submitting || imageBusy || aiGenerating}
              data-sheet-submit
              data-testid="dish-sheet-submit"
            >
              {submitting ? (
                <>
                  <span className="k-spinner k-spinner-sm" aria-hidden="true" />{' '}
                  {isReview ? '上架中…' : '保存中…'}
                </>
              ) : isEdit ? (
                '保存修改'
              ) : isReview ? (
                '审核上架'
              ) : (
                '添加菜品'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
