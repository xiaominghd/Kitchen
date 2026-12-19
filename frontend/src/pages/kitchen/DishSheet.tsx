import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, CSSProperties, FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import type {
  AiDishInput,
  Category,
  CreateDishInput,
  Dish,
  DishFieldsInput,
  DishIngredientInput,
  MenuSnapshot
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
  dish: Dish | null;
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

function initialIngredients(dish: Dish | null): IngredientDraft[] {
  if (!dish || !Array.isArray(dish.ingredients)) return [];
  return dish.ingredients.map((item) => ({
    name: typeof item?.name === 'string' ? item.name : '',
    amount: typeof item?.amount === 'string' ? item.amount : ''
  }));
}

function initialSteps(dish: Dish | null): string[] {
  if (!dish || !Array.isArray(dish.steps)) return [];
  return dish.steps.filter((step): step is string => typeof step === 'string');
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
  const originalImage = typeof dish?.image === 'string' && dish.image ? dish.image : null;

  const [name, setName] = useState(dish?.name ?? '');
  const [emoji, setEmoji] = useState(dish?.emoji ?? '');
  const [category, setCategory] = useState(() => {
    const current = dish?.category ?? '';
    if (current && categories.some((item) => item.id === current)) return current;
    // 新增时默认第一个分类；编辑时如果原分类已不存在，留给用户重新选择。
    if (dish) return '';
    return categories[0]?.id ?? '';
  });
  const [description, setDescription] = useState(dish?.description ?? '');
  const [tag, setTag] = useState(dish?.tag ?? '');
  const [minutes, setMinutes] = useState(String(dish?.minutes ?? 10));
  const [difficulty, setDifficulty] = useState(dish?.difficulty || '简单');
  const [colors, setColors] = useState<[string, string]>(() => safeColors(dish?.colors));
  const [ingredients, setIngredients] = useState<IngredientDraft[]>(() =>
    initialIngredients(dish)
  );
  const [calories, setCalories] = useState(
    dish?.calories === null || dish?.calories === undefined ? '' : String(dish.calories)
  );
  const [steps, setSteps] = useState<string[]>(() => initialSteps(dish));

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

  let imageStateText: string;
  if (imageBusy) {
    imageStateText = '正在压缩和检查图片，请稍候…';
  } else if (previewFailed) {
    imageStateText = '图片加载失败，已显示默认 Logo 封面。';
  } else if (pendingImage) {
    imageStateText = '已选择新图片，保存菜品后才会替换线上图片。';
  } else if (originalImage && imageMode === 'remove') {
    imageStateText = '保存后会移除现有图片，恢复默认 Logo 封面。';
  } else if (originalImage) {
    imageStateText = '当前使用已保存的封面图片。';
  } else {
    imageStateText = '还没有上传图片，使用默认 Logo 封面。';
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
        text: 'AI 会重新生成配料、热量和制作方法，并覆盖当前表单里的这三项内容。不会自动保存，你仍可以检查后再保存。',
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
        !Array.isArray(result.ingredients) ||
        !Array.isArray(result.steps) ||
        typeof result.calories !== 'number'
      ) {
        throw new Error('AI 返回内容格式不正确，当前表单内容已保留。');
      }

      setIngredients(
        result.ingredients.map((item) => ({
          name: typeof item.name === 'string' ? item.name : '',
          amount: typeof item.amount === 'string' ? item.amount : ''
        }))
      );
      setCalories(String(result.calories));
      setSteps(result.steps.map((step) => String(step)));
      setError('');
      setAiFeedback({
        type: 'success',
        message: 'AI 已生成配料、热量和制作方法，请检查后保存。'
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
      return fail(`菜品描述最多 ${MAX_DESCRIPTION} 个字。`, 'dishDescription');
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
          `第 ${index + 1} 步制作方法最多 ${MAX_STEP_LENGTH} 个字。`,
          `dish-step-${index}`
        );
      }
      cleanedSteps.push(stepText);
    }
    if (cleanedSteps.length > MAX_STEPS) {
      return fail(`制作方法最多 ${MAX_STEPS} 步。`, 'dishStepsLabel');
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
      const result =
        isEdit && dish
          ? await api.updateDish(dish.id, fields)
          : await api.createDish({ ...fields, name: trimmedName, category } as CreateDishInput);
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
            <h2 id="sheetTitle">{isEdit ? '编辑菜品' : '新增菜品'}</h2>
            <p>
              {isEdit
                ? '保存后点餐页会立刻更新这道菜。'
                : '填好后保存，点餐页马上就能看到这道菜。'}
            </p>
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
            <div className="k-field">
              <label className="k-label" htmlFor="dishName">
                菜名 <small>必填，最多 {MAX_DISH_NAME} 字</small>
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
                封面图片 <small>可选，JPG / PNG / WebP</small>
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
                  <p
                    className={`k-image-state${
                      imageBusy || pendingImage ? ' is-pending' : ''
                    }`}
                    data-testid="dish-image-state"
                  >
                    {imageStateText}
                  </p>
                  <p className="k-hint">
                    原图最大 8MB，会在本地压缩到最长边约 1600px、解码后不超过 2.5MB；
                    保存菜品时才会提交，取消不会改变线上图片。
                  </p>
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
                  表情符号 <small>可选</small>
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
                  分类 <small>必填</small>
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
                <p className="k-hint">
                  要新增或调整分类，请先关闭表单，到上方「分类」区域操作。
                </p>
              </div>
            </div>

            <div className="k-field">
              <label className="k-label" htmlFor="dishDescription">
                描述 <small>可选，最多 {MAX_DESCRIPTION} 字</small>
              </label>
              <textarea
                className="k-textarea"
                id="dishDescription"
                name="description"
                maxLength={MAX_DESCRIPTION}
                placeholder="这道菜是什么味道？"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={submitting}
                data-testid="dish-description-input"
              />
            </div>

            <div className="k-field">
              <label className="k-label" htmlFor="dishTag">
                标签 <small>可选，最多 {MAX_TAG} 字</small>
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
                  做菜时间 <small>1–{MAX_MINUTES} 分钟</small>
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
                  难度 <small>最多 {MAX_DIFFICULTY} 字</small>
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
                配色 <small>选一套渐变</small>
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
                    配料、热量与制作方法
                  </span>
                  <p className="k-hint">
                    AI 只生成草稿并回填到表单，不会自动保存；请检查后再保存。
                  </p>
                </div>
                <div className="k-ai-panel">
                  <button
                    className="k-btn k-btn-ghost k-btn-sm"
                    type="button"
                    onClick={() => void handleGenerateAi()}
                    disabled={!aiReady || aiGenerating || submitting || !trimmedName}
                    aria-busy={aiGenerating}
                    aria-describedby="dishAiStatus"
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
                  <p
                    className={`k-ai-status${aiHintError ? ' is-error' : ''}`}
                    id="dishAiStatus"
                    title={aiStatus.error ?? undefined}
                    data-testid="dish-ai-status"
                  >
                    {aiHint}
                  </p>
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
                <span className="k-label" id="dishIngredientsLabel">
                  配料{' '}
                  <small>
                    最多 {MAX_INGREDIENTS} 项；名称必填，用量可选
                  </small>
                </span>
                <div
                  className="k-ingredient-rows"
                  role="group"
                  aria-labelledby="dishIngredientsLabel"
                >
                  {ingredients.length === 0 ? (
                    <p className="k-hint">
                      还没有配料，点下方「添加配料」或使用 AI 生成。
                    </p>
                  ) : (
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
                  热量 <small>千卡/份，整数或留空</small>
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
                <p className="k-hint">
                  未知热量请留空，不要用 0 冒充；AI 估算仅供参考。
                </p>
              </div>

              <div className="k-field">
                <span className="k-label" id="dishStepsLabel">
                  制作方法 <small>最多 {MAX_STEPS} 步；按顺序排列</small>
                </span>
                <div
                  className="k-step-rows"
                  role="group"
                  aria-labelledby="dishStepsLabel"
                >
                  {steps.length === 0 ? (
                    <p className="k-hint">
                      还没有制作方法，点下方「添加步骤」或使用 AI 生成。
                    </p>
                  ) : (
                    steps.map((step, index) => (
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
                            aria-label={`第 ${index + 1} 步制作方法`}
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
                              aria-label={`删除第 ${index + 1} 步制作方法`}
                              title="删除步骤"
                              data-testid={`dish-step-remove-${index}`}
                            >
                              <Icon name="trash" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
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
                  <span className="k-spinner k-spinner-sm" aria-hidden="true" /> 保存中…
                </>
              ) : isEdit ? (
                '保存修改'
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
