'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RequiredAsterisk } from '@/components/ui/required-asterisk';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/ui/page-header';
import { SectionHeader } from '@/components/ui/section-header';
import { StatusBadge, type BadgeTone } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { ArrowLeft, Plus, Edit, Trash2, Save, Share2, Copy, CheckCircle2, GripVertical, FileText, Download, Eye, ExternalLink, X, Bold, Italic, Palette, Upload, Minus, Globe, Link as LinkIcon, Building2, Check, ChevronsUpDown, ChevronUp, ChevronDown, ClipboardList, Pencil, Link2 } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { useToast } from '@/hooks/use-toast';
import { FormService, FormWithFields, FormField, FieldType, FormStatus, FormResponse } from '@/lib/formService';
import { ClientService } from '@/lib/clientService';
import { CustomColorPicker } from '@/components/ui/custom-color-picker';
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, DragEndEvent } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { formatDate, formatDateTime } from '@/lib/dateFormat';
import { DEFAULT_GATE_FAIL_MESSAGE } from '@/lib/formGate';

// v11: tone map for form status pills. Replaces FormService.getStatusColor
// (which returns inline bg-X-100 text-X-800 pills) — render with <StatusBadge>.
const FORM_STATUS_TONES: Record<string, BadgeTone> = {
  draft: 'neutral',
  published: 'success',
  closed: 'danger',
};

const titleCase = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s;

// Sortable Field Item Component
interface SortableFieldItemProps {
  field: FormField;
  handleOpenFieldDialog: (field: FormField) => void;
  handleDeleteField: (id: string, label: string) => void;
  editingFieldId: string | null;
  setEditingFieldId: (id: string | null) => void;
  onSaveField: (fieldId: string, updates: Partial<FormField>) => Promise<void>;
}

function SortableFieldItem({ field, handleOpenFieldDialog, handleDeleteField, editingFieldId, setEditingFieldId, onSaveField }: SortableFieldItemProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: field.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const isEditing = editingFieldId === field.id;
  const [editLabel, setEditLabel] = useState(field.label);
  const [editRequired, setEditRequired] = useState(field.required);
  const [editFieldType, setEditFieldType] = useState<FieldType>(field.field_type);
  const [editAllowMultiple, setEditAllowMultiple] = useState(field.allow_multiple || false);
  const [editIncludeOther, setEditIncludeOther] = useState(field.include_other || false);
  const [editAllowAttachments, setEditAllowAttachments] = useState(field.allow_attachments || false);
  const [editRequireYesReason, setEditRequireYesReason] = useState(field.require_yes_reason || false);
  const [editRequireNoReason, setEditRequireNoReason] = useState(field.require_no_reason || false);
  const [editOptions, setEditOptions] = useState<string[]>(field.options || []);
  const [isYesNoDropdown, setIsYesNoDropdown] = useState(field.is_yes_no_dropdown || false);
  // Qualifying question [Jdot/Bolt 2026-12-04] — see lib/formGate.
  const [editGateAnswers, setEditGateAnswers] = useState<string[] | null>(field.gate_answers ?? null);
  const [newOption, setNewOption] = useState('');
  const labelEditRef = useRef<HTMLDivElement>(null);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [showCustomColorPicker, setShowCustomColorPicker] = useState(false);
  const [currentColor, setCurrentColor] = useState('#000000');
  const [savedSelection, setSavedSelection] = useState<Range | null>(null);

  // Sync edit state when field changes
  useEffect(() => {
    setEditLabel(field.label);
    setEditRequired(field.required);
    setEditFieldType(field.field_type);
    setEditAllowMultiple(field.allow_multiple || false);
    setEditIncludeOther(field.include_other || false);
    setEditAllowAttachments(field.allow_attachments || false);
    setEditRequireYesReason(field.require_yes_reason || false);
    setEditRequireNoReason(field.require_no_reason || false);
    setEditOptions(field.options || []);
    setIsYesNoDropdown(field.is_yes_no_dropdown || false);
    setEditGateAnswers(field.gate_answers ?? null);
  }, [field.label, field.required, field.field_type, field.allow_multiple, field.include_other, field.allow_attachments, field.require_yes_reason, field.require_no_reason, field.is_yes_no_dropdown, field.options, field.gate_answers, field.id]);

  // Focus label input when entering edit mode
  useEffect(() => {
    if (isEditing && labelEditRef.current) {
      labelEditRef.current.focus();
      labelEditRef.current.innerHTML = editLabel;
    }
  }, [isEditing]);

  // Helper functions for text selection
  const saveSelection = () => {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      setSavedSelection(selection.getRangeAt(0));
    }
  };

  const restoreSelection = () => {
    if (savedSelection) {
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(savedSelection);
      }
    }
  };

  const applyColorToSelection = (color: string) => {
    if (!labelEditRef.current) return;
    labelEditRef.current.focus();
    restoreSelection();
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
      document.execCommand('foreColor', false, color);
    } else {
      document.execCommand('foreColor', false, color);
    }
  };

  const changeFontSize = (increase: boolean) => {
    if (!labelEditRef.current) return;

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    if (range.collapsed) return; // No text selected

    // Get the parent element of the selection
    const parentElement = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentElement
      : range.commonAncestorContainer as HTMLElement;

    // Find if we're inside a span with fontSize (walk up the DOM)
    let existingSpan: HTMLElement | null = null;
    let current: HTMLElement | null = parentElement;

    while (current && current !== labelEditRef.current) {
      if (current.tagName === 'SPAN' && current.style.fontSize) {
        existingSpan = current;
        break;
      }
      current = current.parentElement;
    }

    // Determine current font size
    let currentSize = 16; // Default
    if (existingSpan) {
      currentSize = parseInt(existingSpan.style.fontSize) || 16;
    } else {
      // Check if selection contains any element with fontSize
      const tempDiv = document.createElement('div');
      tempDiv.appendChild(range.cloneContents());
      const spanWithSize = tempDiv.querySelector('[style*="font-size"]') as HTMLElement;
      if (spanWithSize && spanWithSize.style.fontSize) {
        currentSize = parseInt(spanWithSize.style.fontSize) || 16;
      }
    }

    // Calculate new size (increase/decrease by 2px)
    const newSize = increase
      ? Math.min(72, currentSize + 2)
      : Math.max(10, currentSize - 2);

    // If we're entirely within an existing span with fontSize, just update it
    if (existingSpan &&
        range.startContainer.parentElement === existingSpan &&
        range.endContainer.parentElement === existingSpan) {
      existingSpan.style.fontSize = `${newSize}px`;
      setEditLabel(labelEditRef.current.innerHTML);
    } else {
      // Extract the selected content with all its styles
      const fragment = range.cloneContents();
      const tempDiv = document.createElement('div');
      tempDiv.appendChild(fragment);

      // Create new span with font size
      const span = document.createElement('span');
      span.style.fontSize = `${newSize}px`;
      span.innerHTML = tempDiv.innerHTML;

      // Replace the selection
      range.deleteContents();
      range.insertNode(span);

      setEditLabel(labelEditRef.current.innerHTML);

      // Keep the selection on the new content
      const newRange = document.createRange();
      newRange.selectNodeContents(span);
      selection.removeAllRanges();
      selection.addRange(newRange);
    }
  };

  const handleSave = async () => {
    await onSaveField(field.id, {
      label: editLabel,
      required: editRequired,
      field_type: editFieldType,
      allow_multiple: editAllowMultiple,
      include_other: editIncludeOther,
      allow_attachments: editAllowAttachments,
      is_yes_no_dropdown: isYesNoDropdown,
      require_yes_reason: editRequireYesReason,
      require_no_reason: editRequireNoReason,
      options: editOptions.length > 0 ? editOptions : undefined,
      // Only choice questions can gate, and only on answers that still exist.
      gate_answers: ['radio', 'select', 'checkbox'].includes(editFieldType) && editGateAnswers
        ? (editGateAnswers.filter(a => editOptions.includes(a)).length > 0
            ? editGateAnswers.filter(a => editOptions.includes(a))
            : null)
        : null,
    });
    setEditingFieldId(null);
  };

  const handleCancel = () => {
    setEditLabel(field.label);
    setEditRequired(field.required);
    setEditFieldType(field.field_type);
    setEditAllowMultiple(field.allow_multiple || false);
    setEditIncludeOther(field.include_other || false);
    setEditAllowAttachments(field.allow_attachments || false);
    setEditRequireYesReason(field.require_yes_reason || false);
    setEditRequireNoReason(field.require_no_reason || false);
    setEditOptions(field.options || []);
    setIsYesNoDropdown(field.is_yes_no_dropdown || false);
    setEditGateAnswers(field.gate_answers ?? null);
    setEditingFieldId(null);
  };

  const addOption = () => {
    if (newOption.trim()) {
      setEditOptions([...editOptions, newOption.trim()]);
      setNewOption('');
    }
  };

  const removeOption = (index: number) => {
    setEditOptions(editOptions.filter((_, i) => i !== index));
  };

  /** Move one option up or down.
   *
   *  [Andy, 2026-09-01] The order of `options` is the order respondents see —
   *  the public form maps the array straight out — so until now the only way
   *  to fix a mis-ordered list was to delete every option after the mistake
   *  and retype them.
   *
   *  Buttons rather than drag: these lists are short, and a button works with
   *  a keyboard and on a phone, where the form builder is genuinely used.
   */
  const moveOption = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= editOptions.length) return;
    const next = [...editOptions];
    [next[index], next[target]] = [next[target], next[index]];
    setEditOptions(next);
  };

  // Render field as it appears in the form (public form style)
  if (field.field_type === 'section') {
    return (
      <div ref={setNodeRef} style={style} className="group relative border-b-2 border-cream-300 pb-2">
        <div className="absolute -left-8 top-0 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
          <div {...attributes} {...listeners} className="cursor-grab active:cursor-grabbing text-ink-warm-400 hover:text-ink-warm-700">
            <GripVertical className="h-4 w-4" />
          </div>
        </div>
        {isEditing ? (
          <div className="space-y-3">
            <div>
              <Label className="text-sm text-ink-warm-700">Section Title</Label>
              <div className="flex gap-1 mb-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (!labelEditRef.current) return;
                    labelEditRef.current.focus();
                    document.execCommand('bold', false);
                  }}
                  title="Bold"
                >
                  <Bold className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (!labelEditRef.current) return;
                    labelEditRef.current.focus();
                    document.execCommand('italic', false);
                  }}
                  title="Italic"
                >
                  <Italic className="h-4 w-4" />
                </Button>
                <div className="relative">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      saveSelection();
                      setShowColorPicker(!showColorPicker);
                    }}
                    title="Text Color"
                  >
                    <Palette className="h-4 w-4" />
                  </Button>
                  {showColorPicker && !showCustomColorPicker && (
                    <div className="absolute top-full mt-1 left-0 z-50 bg-white border border-cream-200 rounded-lg shadow-lg p-3 w-64">
                      <div className="flex justify-between items-center mb-2">
                        <span className="text-sm font-medium">Text Color</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setShowColorPicker(false)}
                          className="h-6 w-6 p-0"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="grid grid-cols-8 gap-2 mb-3">
                        {[
                          '#000000', '#374151', '#6B7280', '#9CA3AF',
                          '#EF4444', '#F59E0B', '#10B981', '#3B82F6',
                          '#8B5CF6', '#EC4899', '#F97316', '#14B8A6',
                          '#84CC16', '#EAB308', '#06B6D4', '#6366F1',
                          '#FFFFFF', '#DC2626', '#EA580C', '#3e8692'
                        ].map((color) => (
                          <button
                            key={color}
                            type="button"
                            className="w-6 h-6 rounded border-2 hover:scale-110 transition-transform"
                            style={{
                              backgroundColor: color,
                              borderColor: color === '#FFFFFF' ? '#D1D5DB' : color
                            }}
                            onClick={() => {
                              applyColorToSelection(color);
                              setShowColorPicker(false);
                            }}
                          />
                        ))}
                        <button
                          type="button"
                          className="w-6 h-6 rounded border-2 hover:scale-110 transition-transform relative"
                          style={{
                            background: 'linear-gradient(135deg, #FF0000 0%, #FF7F00 14%, #FFFF00 28%, #00FF00 42%, #0000FF 56%, #4B0082 70%, #9400D3 84%, #FF0000 100%)',
                            borderColor: '#D1D5DB'
                          }}
                          onClick={() => setShowCustomColorPicker(true)}
                          title="Custom Color Picker"
                        />
                      </div>
                    </div>
                  )}
                  {showColorPicker && showCustomColorPicker && (
                    <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[101] bg-white rounded-lg shadow-xl p-4" style={{ width: '420px' }}>
                      <CustomColorPicker
                        isOpen={showCustomColorPicker}
                        onClose={() => {
                          setShowCustomColorPicker(false);
                          setShowColorPicker(false);
                        }}
                        onApply={(color) => {
                          applyColorToSelection(color);
                          setCurrentColor(color);
                          setShowCustomColorPicker(false);
                          setShowColorPicker(false);
                        }}
                        initialColor={currentColor}
                        presetColors={[
                          '#000000', '#374151', '#6B7280', '#9CA3AF',
                          '#EF4444', '#F59E0B', '#10B981', '#3B82F6',
                          '#8B5CF6', '#EC4899', '#F97316', '#14B8A6',
                          '#84CC16', '#EAB308', '#06B6D4', '#6366F1',
                          '#FFFFFF', '#DC2626', '#EA580C', '#3e8692'
                        ]}
                      />
                    </div>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    changeFontSize(false);
                  }}
                  title="Decrease Font Size"
                >
                  <Minus className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    changeFontSize(true);
                  }}
                  title="Increase Font Size"
                >
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
              <div
                ref={labelEditRef}
                contentEditable
                suppressContentEditableWarning
                onInput={(e) => setEditLabel(e.currentTarget.innerHTML)}
                className="font-semibold text-ink-warm-900 border border-cream-200 rounded-md p-2 focus:outline-none focus:ring-2 focus:ring-brand"
                style={{ whiteSpace: 'pre-wrap', wordWrap: 'break-word' }}
              />
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={handleCancel}>
                Cancel
              </Button>
              <Button variant="brand" size="sm" onClick={handleSave}>
                <Save className="h-4 w-4 mr-2" />
                Save
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-ink-warm-900" style={{ whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: field.label }} />
            <div className="flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditingFieldId(field.id)}
                className="hover:bg-brand-soft hover:text-brand hover:border-brand-light"
              >
                <Edit className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleDeleteField(field.id, field.label)}
                className="hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (field.field_type === 'description') {
    return (
      <div ref={setNodeRef} style={style} className="group relative">
        <div className="absolute -left-8 top-0 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
          <div {...attributes} {...listeners} className="cursor-grab active:cursor-grabbing text-ink-warm-400 hover:text-ink-warm-700">
            <GripVertical className="h-4 w-4" />
          </div>
        </div>
        {isEditing ? (
          <div className="space-y-3">
            <div>
              <Label className="text-sm text-ink-warm-700">Description Text</Label>
              <div className="flex gap-1 mb-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (!labelEditRef.current) return;
                    labelEditRef.current.focus();
                    document.execCommand('bold', false);
                  }}
                  title="Bold"
                >
                  <Bold className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (!labelEditRef.current) return;
                    labelEditRef.current.focus();
                    document.execCommand('italic', false);
                  }}
                  title="Italic"
                >
                  <Italic className="h-4 w-4" />
                </Button>
                <div className="relative">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      saveSelection();
                      setShowColorPicker(!showColorPicker);
                    }}
                    title="Text Color"
                  >
                    <Palette className="h-4 w-4" />
                  </Button>
                  {showColorPicker && !showCustomColorPicker && (
                    <div className="absolute top-full mt-1 left-0 z-50 bg-white border border-cream-200 rounded-lg shadow-lg p-3 w-64">
                      <div className="flex justify-between items-center mb-2">
                        <span className="text-sm font-medium">Text Color</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setShowColorPicker(false)}
                          className="h-6 w-6 p-0"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="grid grid-cols-8 gap-2 mb-3">
                        {[
                          '#000000', '#374151', '#6B7280', '#9CA3AF',
                          '#EF4444', '#F59E0B', '#10B981', '#3B82F6',
                          '#8B5CF6', '#EC4899', '#F97316', '#14B8A6',
                          '#84CC16', '#EAB308', '#06B6D4', '#6366F1',
                          '#FFFFFF', '#DC2626', '#EA580C', '#3e8692'
                        ].map((color) => (
                          <button
                            key={color}
                            type="button"
                            className="w-6 h-6 rounded border-2 hover:scale-110 transition-transform"
                            style={{
                              backgroundColor: color,
                              borderColor: color === '#FFFFFF' ? '#D1D5DB' : color
                            }}
                            onClick={() => {
                              applyColorToSelection(color);
                              setShowColorPicker(false);
                            }}
                          />
                        ))}
                        <button
                          type="button"
                          className="w-6 h-6 rounded border-2 hover:scale-110 transition-transform relative"
                          style={{
                            background: 'linear-gradient(135deg, #FF0000 0%, #FF7F00 14%, #FFFF00 28%, #00FF00 42%, #0000FF 56%, #4B0082 70%, #9400D3 84%, #FF0000 100%)',
                            borderColor: '#D1D5DB'
                          }}
                          onClick={() => setShowCustomColorPicker(true)}
                          title="Custom Color Picker"
                        />
                      </div>
                    </div>
                  )}
                  {showColorPicker && showCustomColorPicker && (
                    <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[101] bg-white rounded-lg shadow-xl p-4" style={{ width: '420px' }}>
                      <CustomColorPicker
                        isOpen={showCustomColorPicker}
                        onClose={() => {
                          setShowCustomColorPicker(false);
                          setShowColorPicker(false);
                        }}
                        onApply={(color) => {
                          applyColorToSelection(color);
                          setCurrentColor(color);
                          setShowCustomColorPicker(false);
                          setShowColorPicker(false);
                        }}
                        initialColor={currentColor}
                        presetColors={[
                          '#000000', '#374151', '#6B7280', '#9CA3AF',
                          '#EF4444', '#F59E0B', '#10B981', '#3B82F6',
                          '#8B5CF6', '#EC4899', '#F97316', '#14B8A6',
                          '#84CC16', '#EAB308', '#06B6D4', '#6366F1',
                          '#FFFFFF', '#DC2626', '#EA580C', '#3e8692'
                        ]}
                      />
                    </div>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    changeFontSize(false);
                  }}
                  title="Decrease Font Size"
                >
                  <Minus className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    changeFontSize(true);
                  }}
                  title="Increase Font Size"
                >
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
              <div
                ref={labelEditRef}
                contentEditable
                suppressContentEditableWarning
                onInput={(e) => setEditLabel(e.currentTarget.innerHTML)}
                className="text-ink-warm-700 border border-cream-200 rounded-md p-2 focus:outline-none focus:ring-2 focus:ring-brand"
                style={{ whiteSpace: 'pre-wrap', wordWrap: 'break-word' }}
              />
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={handleCancel}>
                Cancel
              </Button>
              <Button variant="brand" size="sm" onClick={handleSave}>
                <Save className="h-4 w-4 mr-2" />
                Save
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-start justify-between gap-2">
            <div className="text-ink-warm-700 flex-1" style={{ whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: field.label }} />
            <div className="flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditingFieldId(field.id)}
                className="hover:bg-brand-soft hover:text-brand hover:border-brand-light"
              >
                <Edit className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleDeleteField(field.id, field.label)}
                className="hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Link field (embedded content)
  if (field.field_type === 'link') {
    const linkUrl = field.options?.[0] || '';
    return (
      <div ref={setNodeRef} style={style} className="group relative">
        <div className="absolute -left-8 top-0 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
          <div {...attributes} {...listeners} className="cursor-grab active:cursor-grabbing text-ink-warm-400 hover:text-ink-warm-700">
            <GripVertical className="h-4 w-4" />
          </div>
        </div>
        <div className="space-y-2 p-4 border-2 border-dashed border-cream-300 rounded-lg bg-cream-50">
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1">
              {field.label && (
                <div className="font-medium text-ink-warm-900 mb-2" dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              )}
              <div className="text-sm text-ink-warm-700 bg-white rounded p-3 border border-cream-200">
                <p className="font-medium mb-1">Embedded Content</p>
                <p className="text-xs text-ink-warm-500 mb-2">URL: {linkUrl || 'No URL set'}</p>
                <p className="text-xs italic">View the embedded content in the Preview tab</p>
              </div>
            </div>
            <div className="flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleOpenFieldDialog(field)}
                className="hover:bg-brand-soft hover:text-brand hover:border-brand-light"
              >
                <Edit className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleDeleteField(field.id, field.label)}
                className="hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // All other field types with input fields
  return (
    <div ref={setNodeRef} style={style} className="group relative space-y-2">
      <div className="absolute -left-8 top-0 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
        <div {...attributes} {...listeners} className="cursor-grab active:cursor-grabbing text-ink-warm-400 hover:text-ink-warm-700">
          <GripVertical className="h-4 w-4" />
        </div>
      </div>
      {isEditing ? (
        <div className="space-y-3 p-4 border-2 border-brand rounded-lg bg-brand-soft/30">
          <div>
            <Label className="text-sm text-ink-warm-700">Field Label</Label>
            <div className="flex gap-1 mb-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (!labelEditRef.current) return;
                  labelEditRef.current.focus();
                  document.execCommand('bold', false);
                }}
                title="Bold"
              >
                <Bold className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (!labelEditRef.current) return;
                  labelEditRef.current.focus();
                  document.execCommand('italic', false);
                }}
                title="Italic"
              >
                <Italic className="h-4 w-4" />
              </Button>
              <div className="relative">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    saveSelection();
                    setShowColorPicker(!showColorPicker);
                  }}
                  title="Text Color"
                >
                  <Palette className="h-4 w-4" />
                </Button>
                {showColorPicker && !showCustomColorPicker && (
                  <div className="absolute top-full mt-1 left-0 z-50 bg-white border border-cream-200 rounded-lg shadow-lg p-3 w-64">
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-sm font-medium">Text Color</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setShowColorPicker(false)}
                        className="h-6 w-6 p-0"
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="grid grid-cols-8 gap-2 mb-3">
                      {[
                        '#000000', '#374151', '#6B7280', '#9CA3AF',
                        '#EF4444', '#F59E0B', '#10B981', '#3B82F6',
                        '#8B5CF6', '#EC4899', '#F97316', '#14B8A6',
                        '#84CC16', '#EAB308', '#06B6D4', '#6366F1',
                        '#FFFFFF', '#DC2626', '#EA580C', '#3e8692'
                      ].map((color) => (
                        <button
                          key={color}
                          type="button"
                          className="w-6 h-6 rounded border-2 hover:scale-110 transition-transform"
                          style={{
                            backgroundColor: color,
                            borderColor: color === '#FFFFFF' ? '#D1D5DB' : color
                          }}
                          onClick={() => {
                            applyColorToSelection(color);
                            setShowColorPicker(false);
                          }}
                        />
                      ))}
                      <button
                        type="button"
                        className="w-6 h-6 rounded border-2 hover:scale-110 transition-transform relative"
                        style={{
                          background: 'linear-gradient(135deg, #FF0000 0%, #FF7F00 14%, #FFFF00 28%, #00FF00 42%, #0000FF 56%, #4B0082 70%, #9400D3 84%, #FF0000 100%)',
                          borderColor: '#D1D5DB'
                        }}
                        onClick={() => setShowCustomColorPicker(true)}
                        title="Custom Color Picker"
                      />
                    </div>
                  </div>
                )}
                {showColorPicker && showCustomColorPicker && (
                  <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[101] bg-white rounded-lg shadow-xl p-4" style={{ width: '420px' }}>
                    <CustomColorPicker
                      isOpen={showCustomColorPicker}
                      onClose={() => {
                        setShowCustomColorPicker(false);
                        setShowColorPicker(false);
                      }}
                      onApply={(color) => {
                        applyColorToSelection(color);
                        setCurrentColor(color);
                        setShowCustomColorPicker(false);
                        setShowColorPicker(false);
                      }}
                      initialColor={currentColor}
                      presetColors={[
                        '#000000', '#374151', '#6B7280', '#9CA3AF',
                        '#EF4444', '#F59E0B', '#10B981', '#3B82F6',
                        '#8B5CF6', '#EC4899', '#F97316', '#14B8A6',
                        '#84CC16', '#EAB308', '#06B6D4', '#6366F1',
                        '#FFFFFF', '#DC2626', '#EA580C', '#3e8692'
                      ]}
                    />
                  </div>
                )}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  saveSelection();
                  changeFontSize(false);
                }}
                title="Decrease Font Size"
              >
                <Minus className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  saveSelection();
                  changeFontSize(true);
                }}
                title="Increase Font Size"
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            <div
              ref={labelEditRef}
              contentEditable
              suppressContentEditableWarning
              onInput={(e) => setEditLabel(e.currentTarget.innerHTML)}
              className="p-2 border border-cream-200 rounded-md focus:outline-none focus:ring-2 focus:ring-brand bg-white"
              style={{ whiteSpace: 'pre-wrap', wordWrap: 'break-word' }}
            />
          </div>
          <div>
            <Label className="text-sm text-ink-warm-700">Field Type</Label>
            <Select value={editFieldType} onValueChange={(value) => setEditFieldType(value as FieldType)}>
              <SelectTrigger className="focus-brand">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="section">Section Header</SelectItem>
                <SelectItem value="description">Description Text</SelectItem>
                <SelectItem value="link">Link</SelectItem>
                <SelectItem value="text">Short Text</SelectItem>
                <SelectItem value="textarea">Long Text</SelectItem>
                <SelectItem value="email">Email</SelectItem>
                <SelectItem value="number">Number</SelectItem>
                <SelectItem value="select">Dropdown</SelectItem>
                <SelectItem value="radio">Multiple Choice</SelectItem>
                <SelectItem value="checkbox">Checkboxes</SelectItem>
                <SelectItem value="date">Date</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox checked={editRequired} onCheckedChange={(checked) => setEditRequired(checked as boolean)} />
            <Label className="text-sm">Required field</Label>
          </div>
          {['text', 'textarea', 'email', 'number', 'date'].includes(editFieldType) && (
            <div className="flex items-center gap-2">
              <Checkbox checked={editAllowMultiple} onCheckedChange={(checked) => setEditAllowMultiple(checked as boolean)} />
              <Label className="text-sm">Allow multiple answers</Label>
            </div>
          )}
          {['text', 'textarea'].includes(editFieldType) && (
            <div className="flex items-center gap-2">
              <Checkbox checked={editAllowAttachments} onCheckedChange={(checked) => setEditAllowAttachments(checked as boolean)} />
              <Label className="text-sm">Allow file attachments</Label>
            </div>
          )}
          {editFieldType === 'select' && (
            <div className="flex items-center gap-2">
              <Checkbox
                checked={isYesNoDropdown}
                onCheckedChange={(checked) => {
                  setIsYesNoDropdown(checked as boolean);
                  if (checked) {
                    setEditOptions(['Yes', 'No']);
                    setEditIncludeOther(false);
                  } else {
                    setEditOptions([]);
                    setEditRequireYesReason(false);
                    setEditRequireNoReason(false);
                  }
                }}
              />
              <Label className="text-sm">Yes/No dropdown</Label>
            </div>
          )}
          {(editFieldType === 'select' || editFieldType === 'checkbox') && !isYesNoDropdown && (
            <div className="flex items-center gap-2">
              <Checkbox checked={editIncludeOther} onCheckedChange={(checked) => setEditIncludeOther(checked as boolean)} />
              <Label className="text-sm">Include "Other" option</Label>
            </div>
          )}
          {['radio', 'select', 'checkbox'].includes(editFieldType) && editOptions.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  checked={editGateAnswers !== null}
                  onCheckedChange={(checked) => setEditGateAnswers(checked ? [] : null)}
                />
                <Label className="text-sm">Qualifying question (must pass to continue)</Label>
              </div>
              {editGateAnswers !== null && (
                <div className="space-y-1.5 border-l-2 border-brand/40 pl-4">
                  <p className="text-xs text-ink-warm-500">
                    {editFieldType === 'checkbox'
                      ? 'Tick the boxes a respondent must check. All of them are required to continue.'
                      : 'Tick the answers that qualify. Any one of them lets the respondent continue.'}
                  </p>
                  {editOptions.map(opt => (
                    <div key={opt} className="flex items-center gap-2">
                      <Checkbox
                        checked={editGateAnswers.includes(opt)}
                        onCheckedChange={(checked) =>
                          setEditGateAnswers(prev => {
                            const cur = prev ?? [];
                            return checked ? [...cur.filter(a => a !== opt), opt] : cur.filter(a => a !== opt);
                          })}
                      />
                      <Label className="text-sm font-normal">{opt}</Label>
                    </div>
                  ))}
                  {editGateAnswers.length === 0 && (
                    <p className="text-xs text-amber-700">Pick at least one answer, or this question won&apos;t gate anything.</p>
                  )}
                  <p className="text-xs text-ink-warm-500">
                    Put qualifying questions on the first page. Respondents who don&apos;t pass see the not-eligible message from Form Settings and can&apos;t go further.
                  </p>
                </div>
              )}
            </div>
          )}
          {editFieldType === 'select' && isYesNoDropdown && (
            <div className="space-y-2 border-l-2 border-cream-300 pl-4">
              <Label className="text-sm text-ink-warm-700 mb-2">Reason Options</Label>
              <div className="flex items-center gap-2">
                <Checkbox checked={editRequireYesReason} onCheckedChange={(checked) => setEditRequireYesReason(checked as boolean)} />
                <Label className="text-sm">Require reason when "Yes" is selected</Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox checked={editRequireNoReason} onCheckedChange={(checked) => setEditRequireNoReason(checked as boolean)} />
                <Label className="text-sm">Require reason when "No" is selected</Label>
              </div>
            </div>
          )}
          {['select', 'radio', 'checkbox'].includes(editFieldType) && !(editFieldType === 'select' && isYesNoDropdown) && (
            <div>
              <Label className="text-sm text-ink-warm-700">Options</Label>
              <div className="flex gap-2 mb-2">
                <Input
                  value={newOption}
                  onChange={(e) => setNewOption(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && (e.preventDefault(), addOption())}
                  placeholder="Add option"
                  className="focus-brand"
                  disabled={editFieldType === 'select' && isYesNoDropdown}
                />
                <Button variant="brand" type="button" onClick={addOption} size="sm">Add</Button>
              </div>
              <div className="space-y-1">
                {editOptions.map((option, index) => {
                  const locked = editFieldType === 'select' && isYesNoDropdown;
                  return (
                    <div key={index} className="flex items-center gap-2 p-2 bg-white border border-cream-200 rounded">
                      <span className="text-[11px] tabular-nums text-ink-warm-300 w-4 text-right">{index + 1}</span>
                      <span className="flex-1">{option}</span>
                      <Button
                        variant="ghost" size="sm" className="h-7 w-7 p-0"
                        onClick={() => moveOption(index, -1)}
                        disabled={locked || index === 0}
                        title="Move up"
                      >
                        <ChevronUp className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost" size="sm" className="h-7 w-7 p-0"
                        onClick={() => moveOption(index, 1)}
                        disabled={locked || index === editOptions.length - 1}
                        title="Move down"
                      >
                        <ChevronDown className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => removeOption(index)} disabled={locked} title="Remove">
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {editFieldType === 'select' && isYesNoDropdown && (
            <div className="p-3 bg-cream-50 border border-cream-200 rounded-md">
              <Label className="text-sm text-ink-warm-700 mb-2">Dropdown Options (Locked)</Label>
              <div className="space-y-1 mt-2">
                {editOptions.map((option, index) => (
                  <div key={index} className="flex items-center gap-2 p-2 bg-white border border-cream-200 rounded">
                    <span className="flex-1">{option}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="flex gap-2 pt-2">
            <Button variant="outline" size="sm" onClick={handleCancel}>
              Cancel
            </Button>
            <Button variant="brand" size="sm" onClick={handleSave}>
              <Save className="h-4 w-4 mr-2" />
              Save
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between">
            <Label>
              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              {field.required && <span className="text-rose-500 ml-1">*</span>}
              {(field.gate_answers?.length ?? 0) > 0 && (
                <StatusBadge tone="brand" size="sm" className="ml-2 align-middle">Qualifying</StatusBadge>
              )}
            </Label>
            <div className="flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditingFieldId(field.id)}
                className="hover:bg-brand-soft hover:text-brand hover:border-brand-light"
              >
                <Edit className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleDeleteField(field.id, field.label)}
                className="hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
      {field.field_type === 'text' && (
        <>
          <Input
            placeholder={`Enter ${field.label.replace(/<[^>]*>/g, '').toLowerCase()}...`}
            className="focus-brand"
            disabled
          />
          {field.allow_attachments && (
            <div className="border-2 border-dashed border-cream-300 rounded-lg p-4 text-center bg-cream-50">
              <div className="flex items-center justify-center gap-2">
                <Upload className="w-4 h-4 text-ink-warm-500" />
                <p className="text-sm text-ink-warm-500">Drag files here or click to upload</p>
              </div>
            </div>
          )}
        </>
      )}
      {field.field_type === 'textarea' && (
        <>
          <Textarea
            rows={4}
            placeholder={`Enter ${field.label.replace(/<[^>]*>/g, '').toLowerCase()}...`}
            className="focus-brand"
            disabled
          />
          {field.allow_attachments && (
            <div className="border-2 border-dashed border-cream-300 rounded-lg p-4 text-center bg-cream-50">
              <div className="flex items-center justify-center gap-2">
                <Upload className="w-4 h-4 text-ink-warm-500" />
                <p className="text-sm text-ink-warm-500">Drag files here or click to upload</p>
              </div>
            </div>
          )}
        </>
      )}
      {field.field_type === 'email' && (
        <Input
          type="email"
          placeholder="email@example.com"
          className="focus-brand"
          disabled
        />
      )}
      {field.field_type === 'number' && (
        <Input
          type="number"
          placeholder="Enter number..."
          className="focus-brand"
          disabled
        />
      )}
      {field.field_type === 'date' && (
        // Form-builder preview pane: native date input is intentional
        // here because end-users on /public/forms/* see exactly this
        // rendering. DateField is for admin pages, not form previews.
        // lint-conventions: disable-next-line no-input-type-date
        <Input type="date" className="focus-brand" disabled />
      )}
      {field.field_type === 'select' && (
        <Select disabled>
          <SelectTrigger className="focus-brand">
            <SelectValue placeholder="Select an option..." />
          </SelectTrigger>
          <SelectContent>
            {field.options?.map((option, idx) => (
              <SelectItem key={idx} value={option}>{option}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {field.field_type === 'radio' && (
        <div className="space-y-2">
          {field.options?.map((option, idx) => (
            <div key={idx} className="flex items-center space-x-2">
              <input type="radio" disabled className="h-4 w-4" />
              <Label className="text-sm font-normal">{option}</Label>
            </div>
          ))}
        </div>
      )}
      {field.field_type === 'checkbox' && (
        <div className="space-y-2">
          {field.options?.map((option, idx) => (
            <div key={idx} className="flex items-center space-x-2">
              <Checkbox disabled />
              <Label className="text-sm font-normal">{option}</Label>
            </div>
          ))}
          {field.include_other && (
            <div className="flex items-center space-x-2">
              <Checkbox disabled />
              <Label className="text-sm font-normal">Other</Label>
            </div>
          )}
        </div>
      )}
        </>
      )}
    </div>
  );
}

// Sortable Page Tab Component
interface SortablePageTabProps {
  pageNum: number;
  currentPage: number;
  fieldsCount: number;
  totalPages: number;
  onPageClick: (pageNum: number) => void;
  onDeletePage: (pageNum: number) => void;
}

function SortablePageTab({ pageNum, currentPage, fieldsCount, totalPages, onPageClick, onDeletePage }: SortablePageTabProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: `page-${pageNum}` });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div ref={setNodeRef} style={style} className="relative flex items-center">
      <div className="flex items-center border border-cream-200 rounded-md overflow-hidden">
        <div
          {...attributes}
          {...listeners}
          className="cursor-grab active:cursor-grabbing px-1 py-2 bg-cream-50 hover:bg-cream-100 border-r border-cream-200"
        >
          <GripVertical className="h-4 w-4 text-ink-warm-400" />
        </div>
        <Button
          variant={currentPage === pageNum ? 'brand' : 'outline'}
          size="sm"
          onClick={() => onPageClick(pageNum)}
          className="rounded-none border-0"
        >
          Page {pageNum}
          <span className="ml-2 text-xs opacity-75 tabular-nums">({fieldsCount})</span>
        </Button>
      </div>
      {totalPages > 1 && (
        <Button
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            onDeletePage(pageNum);
          }}
          className="h-5 w-5 p-0 absolute -top-2 -right-2 bg-white border border-cream-200 rounded-full hover:bg-rose-50 hover:border-rose-300"
        >
          <X className="h-3 w-3 text-rose-600" />
        </Button>
      )}
    </div>
  );
}

export default function FormBuilderPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const formId = params.id as string;

  const [form, setForm] = useState<FormWithFields | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState(searchParams.get('tab') || 'build');
  const [copiedLink, setCopiedLink] = useState(false);

  // Connect subdomain dialog state
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [subdomainEnabled, setSubdomainEnabled] = useState(false);
  const [subdomainUrl, setSubdomainUrl] = useState('');
  const [savingConnect, setSavingConnect] = useState(false);

  // Build tab state
  const [isEditingInfo, setIsEditingInfo] = useState(false);
  const [editedName, setEditedName] = useState('');
  const [editedDescription, setEditedDescription] = useState('');
  const [editedStatus, setEditedStatus] = useState<FormStatus>('draft');
  // Post-submit close-out. Blank = the default sentence on the success screen.
  const [editedThankYou, setEditedThankYou] = useState('');
  const [editedGateFail, setEditedGateFail] = useState('');
  const [isSavingInfo, setIsSavingInfo] = useState(false);

  // Field editor state
  const [isFieldDialogOpen, setIsFieldDialogOpen] = useState(false);
  const [editingField, setEditingField] = useState<FormField | null>(null);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [showCustomColorPicker, setShowCustomColorPicker] = useState(false);
  const [currentColor, setCurrentColor] = useState('#000000');
  const [savedSelection, setSavedSelection] = useState<Range | null>(null);
  const labelInputRef = useRef<HTMLDivElement>(null);
  const isInitialMount = useRef(true);
  const [fieldForm, setFieldForm] = useState({
    field_type: 'text' as FieldType,
    label: '',
    required: false,
    options: [] as string[],
    page_number: 1,
  });
  const [optionInput, setOptionInput] = useState('');
  const [isSavingField, setIsSavingField] = useState(false);
  const [expandedFieldId, setExpandedFieldId] = useState<string | null>(null);
  const [inlineEditingFieldId, setInlineEditingFieldId] = useState<string | null>(null);

  // Preview state
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);

  // Responses tab state
  const [responses, setResponses] = useState<FormResponse[]>([]);
  const [loadingResponses, setLoadingResponses] = useState(false);
  const [selectedResponse, setSelectedResponse] = useState<FormResponse | null>(null);
  const [isResponseDialogOpen, setIsResponseDialogOpen] = useState(false);
  const [allClients, setAllClients] = useState<{ id: string; name: string; email: string }[]>([]);
  const [linkingResponseId, setLinkingResponseId] = useState<string | null>(null);
  const [linkClientSearch, setLinkClientSearch] = useState('');

  // Page management state
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [pageOrder, setPageOrder] = useState<number[]>([]);

  // Drag and drop sensors
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  useEffect(() => {
    fetchForm();
  }, [formId]);

  // Fetch responses after form is loaded (need form.id for the query)
  useEffect(() => {
    if (form?.id) {
      fetchResponses();
    }
  }, [form?.id]);

  useEffect(() => {
    if (activeTab === 'responses' && form?.id) {
      fetchResponses(); // Refresh when tab is clicked
    }
  }, [activeTab]);

  // Auto-open response dialog if view query param is set
  useEffect(() => {
    const viewResponseId = searchParams.get('view');
    if (viewResponseId && responses.length > 0) {
      const responseToView = responses.find(r => r.id === viewResponseId);
      if (responseToView) {
        setSelectedResponse(responseToView);
        setIsResponseDialogOpen(true);
      }
    }
  }, [searchParams, responses]);

  const fetchForm = async () => {
    try {
      setLoading(true);
      // Support both UUID and slug in URL
      const data = await FormService.getFormByIdOrSlug(formId);
      if (!data) {
        toast({
          title: 'Form not found',
          variant: 'destructive',
        });
        router.push('/forms');
        return;
      }
      setForm(data);
      setEditedName(data.name);
      setEditedDescription(data.description || '');
      setEditedThankYou((data as any).thank_you_message || '');
      setEditedGateFail((data as any).gate_fail_message || '');
      setEditedStatus(data.status);

      // Page count comes from the form, not the fields. A page with no fields
      // — which is exactly what a thank-you page is — leaves no trace in
      // form_fields, so deriving it here used to delete that page on reload.
      // Fields still act as a floor, so a form saved before page_count existed
      // cannot lose pages it demonstrably has.
      const maxFieldPage = data.fields.reduce((max, field) => Math.max(max, field.page_number), 1);
      const maxPage = Math.max((data as any).page_count ?? 1, maxFieldPage);
      setTotalPages(maxPage);

      // Initialize page order if not set
      if (pageOrder.length !== maxPage) {
        setPageOrder(Array.from({ length: maxPage }, (_, i) => i + 1));
      }

      // Reset to first page if current page is beyond total
      if (currentPage > maxPage) {
        setCurrentPage(1);
      }
    } catch (error) {
      console.error('Error fetching form:', error);
      toast({
        title: 'Load failed',
        description: error instanceof Error ? error.message : 'Failed to load form',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const fetchResponses = async () => {
    if (!form?.id) return; // Wait for form to load
    try {
      setLoadingResponses(true);
      const data = await FormService.getResponses(form.id);
      setResponses(data);
    } catch (error) {
      console.error('Error fetching responses:', error);
      toast({
        title: 'Load failed',
        description: error instanceof Error ? error.message : 'Failed to load responses',
        variant: 'destructive',
      });
    } finally {
      setLoadingResponses(false);
    }
  };

  const handleSaveInfo = async () => {
    if (!editedName.trim()) {
      toast({
        title: 'Form name required',
        variant: 'destructive',
      });
      return;
    }

    if (!form?.id) {
      toast({
        title: 'Form not loaded',
        variant: 'destructive',
      });
      return;
    }

    try {
      setIsSavingInfo(true);
      await FormService.updateForm({
        id: form.id,
        name: editedName,
        description: editedDescription,
        status: editedStatus,
        // Empty textarea means "use the default", so store null rather than
        // an empty string — otherwise the success screen would render a blank
        // line where the confirmation sentence belongs.
        thank_you_message: editedThankYou.trim() || null,
        gate_fail_message: editedGateFail.trim() || null,
      });
      toast({ title: 'Form updated' });
      setIsEditingInfo(false);
      await fetchForm();
    } catch (error) {
      console.error('Error updating form:', error);
      toast({
        title: 'Update failed',
        description: error instanceof Error ? error.message : 'Failed to update form',
        variant: 'destructive',
      });
    } finally {
      setIsSavingInfo(false);
    }
  };

  const handleOpenFieldDialog = (field?: FormField) => {
    if (field) {
      setEditingField(field);
      setFieldForm({
        field_type: field.field_type,
        label: field.label,
        required: field.required,
        options: field.options || [],
        page_number: field.page_number,
      });
    } else {
      setEditingField(null);
      setFieldForm({
        field_type: 'text',
        label: '',
        required: false,
        options: [],
        page_number: currentPage,
      });
    }
    setIsFieldDialogOpen(true);
    isInitialMount.current = true; // Mark that we need to sync
  };

  // Sync content only on dialog open or field change
  useEffect(() => {
    if (isInitialMount.current && labelInputRef.current && isFieldDialogOpen) {
      labelInputRef.current.innerHTML = fieldForm.label;
      isInitialMount.current = false;
    }
  }, [isFieldDialogOpen, editingField?.id]);

  const handleSaveField = async () => {
    if (!fieldForm.label.trim()) {
      toast({
        title: 'Field label required',
        variant: 'destructive',
      });
      return;
    }

    // Validate options for select/radio/checkbox
    if (['select', 'radio', 'checkbox'].includes(fieldForm.field_type) && fieldForm.options.length === 0) {
      toast({
        title: 'Add at least one option',
        variant: 'destructive',
      });
      return;
    }

    if (!editingField && !form?.id) {
      toast({
        title: 'Form not loaded',
        variant: 'destructive',
      });
      return;
    }

    try {
      setIsSavingField(true);
      if (editingField) {
        await FormService.updateField({
          id: editingField.id,
          ...fieldForm,
        });
      } else {
        await FormService.createField({
          form_id: form!.id,
          ...fieldForm,
        });
      }
      toast({ title: editingField ? 'Field updated' : 'Field created' });
      setIsFieldDialogOpen(false);
      await fetchForm();
    } catch (error) {
      console.error('Error saving field:', error);
      toast({
        title: 'Save failed',
        // Supabase rejects throw a PostgrestError — a plain object, not an
        // Error — so `instanceof Error` was false and every failure showed the
        // same generic string. An RLS denial in particular looked identical to
        // a network blip. Read .message off whatever we got.
        description: (error as any)?.message || (error as any)?.hint
          || (error instanceof Error ? error.message : 'Failed to save field'),
        variant: 'destructive',
      });
    } finally {
      setIsSavingField(false);
    }
  };

  // [v11 destructive Dialog] confirm() replaced by deleteFieldPending
  // state + confirmDeleteField below. 2026-06-05.
  const [deleteFieldPending, setDeleteFieldPending] = useState<{ id: string; label: string } | null>(null);
  const [deletingField, setDeletingField] = useState(false);

  const handleDeleteField = (fieldId: string, fieldLabel: string) => {
    setDeleteFieldPending({ id: fieldId, label: fieldLabel });
  };

  const confirmDeleteField = async () => {
    if (!deleteFieldPending) return;
    setDeletingField(true);
    try {
      await FormService.deleteField(deleteFieldPending.id);
      toast({ title: 'Field deleted' });
      setDeleteFieldPending(null);
      await fetchForm();
    } catch (error) {
      console.error('Error deleting field:', error);
      toast({
        title: 'Delete failed',
        description: error instanceof Error ? error.message : 'Failed to delete field',
        variant: 'destructive',
      });
    } finally {
      setDeletingField(false);
    }
  };

  const handleInlineSaveField = async (fieldId: string, updates: Partial<FormField>) => {
    try {
      await FormService.updateField({
        id: fieldId,
        ...updates,
      });
      toast({ title: 'Field updated' });
      await fetchForm();
    } catch (error) {
      console.error('Error updating field:', error);
      toast({
        title: 'Update failed',
        description: error instanceof Error ? error.message : 'Failed to update field',
        variant: 'destructive',
      });
      throw error;
    }
  };

  const handleCopyShareLink = () => {
    // Use slug for shorter URL if available
    const identifier = form?.slug || form?.id || formId;
    const shareUrl = `${window.location.origin}/public/forms/${identifier}`;
    navigator.clipboard.writeText(shareUrl);
    setCopiedLink(true);
    toast({
      title: 'Link copied',
      description: 'Share link copied to clipboard.',
    });
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleOpenShareLink = () => {
    // Use slug for shorter URL if available
    const identifier = form?.slug || form?.id || formId;
    const shareUrl = `${window.location.origin}/public/forms/${identifier}`;
    window.open(shareUrl, '_blank');
  };

  const handleOpenConnectDialog = () => {
    setSubdomainEnabled(form?.subdomain_enabled || false);
    setSubdomainUrl(form?.subdomain_url || '');
    setConnectDialogOpen(true);
  };

  const handleSaveConnect = async () => {
    if (!form) return;
    setSavingConnect(true);
    try {
      await FormService.updateForm({
        id: form.id,
        subdomain_enabled: subdomainEnabled,
        subdomain_url: subdomainEnabled ? subdomainUrl : null,
      });
      setForm({
        ...form,
        subdomain_enabled: subdomainEnabled,
        subdomain_url: subdomainEnabled ? subdomainUrl : null,
      });
      setConnectDialogOpen(false);
      toast({
        title: 'Settings saved',
        description: 'Subdomain connection settings updated.',
      });
    } catch (error) {
      console.error('Error saving connect settings:', error);
      toast({
        title: 'Save failed',
        description: error instanceof Error ? error.message : 'Failed to save connection settings',
        variant: 'destructive',
      });
    } finally {
      setSavingConnect(false);
    }
  };

  const handleExportCSV = async () => {
    if (!form?.id) return;
    try {
      const csv = await FormService.exportResponsesToCSV(form.id);
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${form?.name || 'form'}_responses.csv`;
      a.click();
      window.URL.revokeObjectURL(url);
      toast({ title: 'Responses exported' });
    } catch (error) {
      console.error('Error exporting responses:', error);
      toast({
        title: 'Export failed',
        description: error instanceof Error ? error.message : 'Failed to export responses',
        variant: 'destructive',
      });
    }
  };

  const handleViewResponse = (response: FormResponse) => {
    setSelectedResponse(response);
    setIsResponseDialogOpen(true);
  };

  // [v11 destructive Dialog] confirm() replaced by deleteResponsePending
  // state + confirmDeleteResponse below. 2026-06-05.
  const [deleteResponsePending, setDeleteResponsePending] = useState<string | null>(null);
  const [deletingResponse, setDeletingResponse] = useState(false);

  const handleDeleteResponse = (responseId: string) => {
    setDeleteResponsePending(responseId);
  };

  const confirmDeleteResponse = async () => {
    if (!deleteResponsePending) return;
    setDeletingResponse(true);
    try {
      await FormService.deleteResponse(deleteResponsePending);
      toast({ title: 'Response deleted' });
      setDeleteResponsePending(null);
      await fetchResponses();
    } catch (error) {
      console.error('Error deleting response:', error);
      toast({
        title: 'Delete failed',
        description: error instanceof Error ? error.message : 'Failed to delete response',
        variant: 'destructive',
      });
    } finally {
      setDeletingResponse(false);
    }
  };

  const fetchClients = async () => {
    try {
      const clients = await ClientService.getAllClients();
      setAllClients(clients.map(c => ({ id: c.id, name: c.name, email: c.email || '' })));
    } catch (err) {
      console.error('Error fetching clients:', err);
    }
  };

  const handleLinkClient = async (responseId: string, clientId: string) => {
    try {
      await FormService.linkResponseToClient(responseId, clientId);
      setLinkingResponseId(null);
      setLinkClientSearch('');
      await fetchResponses();
      toast({ title: 'Response linked', description: 'Response linked to client.' });
    } catch (error) {
      console.error('Error linking response:', error);
      toast({ title: 'Link failed', description: error instanceof Error ? error.message : 'Failed to link response', variant: 'destructive' });
    }
  };

  const handleUnlinkClient = async (responseId: string) => {
    try {
      await FormService.linkResponseToClient(responseId, null);
      await fetchResponses();
      toast({ title: 'Client unlinked', description: 'Client removed from response.' });
    } catch (error) {
      console.error('Error unlinking response:', error);
      toast({ title: 'Unlink failed', description: error instanceof Error ? error.message : 'Failed to unlink response', variant: 'destructive' });
    }
  };

  const handleDownloadPDF = async (response: FormResponse) => {
    if (!form) return;

    try {
      const pdf = new jsPDF('p', 'mm', 'a4');
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();
      const margin = 15;
      const contentWidth = pdfWidth - (margin * 2);
      const htmlWidth = 550; // Fixed HTML width for rendering
      let currentY = margin;

      // Extract URLs from text
      const extractUrls = (text: string): string[] => {
        const urlRegex = /(https?:\/\/[^\s<>"{}|\\^`[\]]+)/g;
        return text.match(urlRegex) || [];
      };

      // Check for new page
      const checkNewPage = (height: number) => {
        if (currentY + height > pdfHeight - margin) {
          pdf.addPage();
          currentY = margin;
        }
      };

      // Render HTML and get link positions
      const renderCardWithLinks = async (html: string, linkData: { url: string; selector: string }[]) => {
        const container = document.createElement('div');
        container.style.cssText = `position:absolute;left:-9999px;top:0;width:${htmlWidth}px;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif;`;
        container.innerHTML = html;
        document.body.appendChild(container);

        // Get positions of all link elements
        const linkPositions: { url: string; x: number; y: number; width: number; height: number }[] = [];
        const linkElements = container.querySelectorAll('[data-link]');
        const containerRect = container.getBoundingClientRect();

        linkElements.forEach((el) => {
          const rect = el.getBoundingClientRect();
          const url = el.getAttribute('data-url') || '';
          linkPositions.push({
            url,
            x: rect.left - containerRect.left,
            y: rect.top - containerRect.top,
            width: rect.width,
            height: rect.height
          });
        });

        // Render to canvas
        const canvas = await html2canvas(container, {
          scale: 2,
          useCORS: true,
          logging: false,
          backgroundColor: '#ffffff'
        });

        document.body.removeChild(container);

        return { canvas, linkPositions, containerHeight: containerRect.height };
      };

      // === HEADER ===
      const headerHtml = `
        <div style="padding-bottom: 12px; border-bottom: 2px solid #e5e7eb;">
          <div style="font-size: 20px; font-weight: 700; color: #111827; margin-bottom: 4px;">${form.name}</div>
          <div style="font-size: 11px; color: #6b7280;">Submitted on ${formatDateTime(response.submitted_at)}</div>
        </div>
      `;
      const { canvas: headerCanvas } = await renderCardWithLinks(headerHtml, []);
      const headerH = (headerCanvas.height * contentWidth) / headerCanvas.width;
      pdf.addImage(headerCanvas.toDataURL('image/png'), 'PNG', margin, currentY, contentWidth, headerH);
      currentY += headerH + 8;

      // === FIELDS ===
      const sortedFields = [...form.fields].sort((a, b) => (a.page_number - b.page_number) || (a.display_order - b.display_order));

      for (const field of sortedFields) {
        if (['section', 'description', 'link'].includes(field.field_type)) continue;

        const value = response.response_data[field.id];
        const reason = response.response_data[`${field.id}_reason`];
        const attachments = response.response_data[`${field.id}_attachments`] as string[] | undefined;

        const cleanValue = (Array.isArray(value) ? value.join(', ') : String(value || '')).replace(/\t/g, ' ');
        const cleanReason = reason ? String(reason).replace(/\t/g, ' ') : '';
        const urls = extractUrls(cleanValue);
        const attachmentUrls = attachments || [];

        // Format value for HTML display - wrap URLs in data-link spans
        let displayValue = '';
        if (!cleanValue || cleanValue === 'undefined' || cleanValue === 'null' || cleanValue === '') {
          displayValue = '<span style="color: #9ca3af; font-style: italic;">No response</span>';
        } else {
          let escaped = cleanValue
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\n/g, '<br>');

          // Wrap URLs with data-link attribute for position tracking
          urls.forEach((url, idx) => {
            const escapedUrl = url.replace(/&/g, '&amp;');
            escaped = escaped.replace(
              escapedUrl,
              `<span data-link="url-${idx}" data-url="${url}" style="color: #2563eb; cursor: pointer;">${escapedUrl}</span>`
            );
          });
          displayValue = escaped;
        }

        // Build reason HTML
        const reasonHtml = cleanReason ? `
          <div style="margin-top: 10px; padding: 8px 10px; background: #f3f4f6; border-radius: 4px; border-left: 3px solid #9ca3af;">
            <div style="font-size: 10px; color: #6b7280; font-weight: 600; margin-bottom: 3px;">Reason:</div>
            <div style="font-size: 11px; color: #374151; line-height: 1.5;">${cleanReason.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</div>
          </div>
        ` : '';

        // Build attachments HTML with data-link for tracking
        const attachmentsHtml = attachmentUrls.length > 0 ? `
          <div style="margin-top: 10px;">
            <div style="font-size: 10px; color: #6b7280; font-weight: 600; margin-bottom: 4px;">Attachments:</div>
            ${attachmentUrls.map((url, idx) => {
              const name = decodeURIComponent(url.split('/').pop() || 'Attachment');
              return `<div data-link="attach-${idx}" data-url="${url}" style="font-size: 11px; color: #2563eb; margin-bottom: 2px; cursor: pointer;">${name}</div>`;
            }).join('')}
          </div>
        ` : '';

        // Build complete card HTML - field.label contains HTML with styled content
        const cardHtml = `<div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;"><div style="padding: 10px 14px; background: #f9fafb; border-bottom: 1px solid #e5e7eb;"><div style="font-size: 12px; font-weight: 600; color: #374151; line-height: 1.5; word-wrap: break-word;">${field.label}${field.required ? '<span style="color: #ef4444;"> *</span>' : ''}</div></div><div style="padding: 12px 14px; background: white;"><div style="font-size: 12px; color: #1f2937; line-height: 1.6; word-wrap: break-word;">${displayValue}</div>${reasonHtml}${attachmentsHtml}</div></div>`;

        // Render card and get link positions
        const { canvas: cardCanvas, linkPositions, containerHeight } = await renderCardWithLinks(cardHtml, []);
        const cardH = (cardCanvas.height * contentWidth) / cardCanvas.width;

        checkNewPage(cardH + 6);

        // Add card image
        pdf.addImage(cardCanvas.toDataURL('image/png'), 'PNG', margin, currentY, contentWidth, cardH);

        // Add clickable link annotations at exact positions
        const scale = contentWidth / htmlWidth;
        for (const link of linkPositions) {
          const pdfX = margin + (link.x * scale);
          const pdfY = currentY + (link.y * scale);
          const pdfW = link.width * scale;
          const pdfH = link.height * scale;
          pdf.link(pdfX, pdfY, pdfW, pdfH, { url: link.url });
        }

        currentY += cardH + 6;
      }

      const fileName = `${form.name.replace(/[^a-z0-9]/gi, '_')}_response_${new Date(response.submitted_at).toISOString().split('T')[0]}.pdf`;
      pdf.save(fileName);

      toast({ title: 'PDF downloaded' });
    } catch (error) {
      console.error('Error generating PDF:', error);
      toast({ title: 'PDF generation failed', description: error instanceof Error ? error.message : 'Failed to generate PDF', variant: 'destructive' });
    }
  };

  const addOption = () => {
    if (optionInput.trim()) {
      setFieldForm(prev => ({
        ...prev,
        options: [...prev.options, optionInput.trim()]
      }));
      setOptionInput('');
    }
  };

  const removeOption = (index: number) => {
    setFieldForm(prev => ({
      ...prev,
      options: prev.options.filter((_, i) => i !== index)
    }));
  };

  // Helper functions for managing text selection in contentEditable
  const saveSelection = () => {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      setSavedSelection(selection.getRangeAt(0));
    }
  };

  const restoreSelection = () => {
    if (savedSelection) {
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(savedSelection);
      }
    }
  };

  const applyColorToSelection = (color: string) => {
    if (!labelInputRef.current) return;

    // Focus the input first
    labelInputRef.current.focus();

    // Restore the saved selection
    restoreSelection();

    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
      // Apply color to selected text
      document.execCommand('foreColor', false, color);
    } else {
      // No selection - just apply color for future typing
      document.execCommand('foreColor', false, color);
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;

    if (!over || !form) return;

    if (active.id !== over.id) {
      const fieldsOnCurrentPage = form.fields.filter(f => f.page_number === currentPage);
      const fieldsOnOtherPages = form.fields.filter(f => f.page_number !== currentPage);

      const oldIndex = fieldsOnCurrentPage.findIndex(f => f.id === active.id);
      const newIndex = fieldsOnCurrentPage.findIndex(f => f.id === over.id);

      if (oldIndex === -1 || newIndex === -1) return;

      const reorderedFields = arrayMove(fieldsOnCurrentPage, oldIndex, newIndex);

      // Update display orders in the reordered fields
      const updatedFieldsOnCurrentPage = reorderedFields.map((field, index) => ({
        ...field,
        display_order: index
      }));

      // Optimistically update local state immediately
      setForm({
        ...form,
        fields: [...fieldsOnOtherPages, ...updatedFieldsOnCurrentPage].sort((a, b) => {
          if (a.page_number !== b.page_number) return a.page_number - b.page_number;
          return a.display_order - b.display_order;
        })
      });

      // Save to database in background
      const updates = updatedFieldsOnCurrentPage.map((field, index) => ({
        id: field.id,
        display_order: index,
        page_number: currentPage
      }));

      try {
        await FormService.updateFieldPositions(updates);
      } catch (error) {
        console.error('Error reordering fields:', error);
        toast({
          title: 'Reorder failed',
          description: error instanceof Error ? error.message : 'Failed to save field order',
          variant: 'destructive',
        });
        // Revert by fetching from server
        await fetchForm();
      }
    }
  };

  const handlePageDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;

    if (!over || !form) return;

    const activeId = String(active.id).replace('page-', '');
    const overId = String(over.id).replace('page-', '');

    if (activeId !== overId) {
      const oldIndex = pageOrder.findIndex(p => p === parseInt(activeId));
      const newIndex = pageOrder.findIndex(p => p === parseInt(overId));

      if (oldIndex === -1 || newIndex === -1) return;

      // Reorder pages
      const reorderedPages = arrayMove(pageOrder, oldIndex, newIndex);

      // Create mapping: old page number -> new page number (position)
      const pageMapping: Record<number, number> = {};
      reorderedPages.forEach((oldPageNum, newPosition) => {
        pageMapping[oldPageNum] = newPosition + 1;
      });

      // Update current page to maintain the view
      const newCurrentPage = pageMapping[currentPage];
      setCurrentPage(newCurrentPage);

      // Update form fields with new page numbers optimistically
      const updatedFormFields = form.fields.map(field => ({
        ...field,
        page_number: pageMapping[field.page_number]
      }));

      setForm({
        ...form,
        fields: updatedFormFields
      });

      // Update page order to be sequential [1, 2, 3, ...]
      setPageOrder(Array.from({ length: totalPages }, (_, i) => i + 1));

      // Update all fields with new page numbers in database
      const updatedFields = form.fields.map(field => ({
        id: field.id,
        display_order: field.display_order,
        page_number: pageMapping[field.page_number]
      }));

      try {
        await FormService.updateFieldPositions(updatedFields);
      } catch (error) {
        console.error('Error reordering pages:', error);
        toast({
          title: 'Reorder failed',
          description: error instanceof Error ? error.message : 'Failed to reorder pages',
          variant: 'destructive',
        });
        // Revert by fetching from server
        await fetchForm();
      }
    }
  };

  const handleAddPage = async () => {
    const newPageNum = totalPages + 1;
    setTotalPages(newPageNum);
    setPageOrder(prev => [...prev, newPageNum]);
    setCurrentPage(newPageNum);
    // Persist immediately. The page is real the moment it is added, even with
    // no fields on it, and the old code only ever held it in React state.
    if (form?.id) {
      try {
        await FormService.updateForm({ id: form.id, page_count: newPageNum });
      } catch (error) {
        toast({
          title: 'Page not saved',
          description: error instanceof Error ? error.message : 'Could not save the new page.',
          variant: 'destructive',
        });
      }
    }
  };

  // [v11 destructive Dialog] confirm() replaced by deletePagePending
  // state + confirmDeletePage below. Pre-existing behavior preserved:
  // empty pages delete immediately (no prompt), pages with fields go
  // through the Dialog. 2026-06-05.
  const [deletePagePending, setDeletePagePending] = useState<{ pageNumber: number; fieldCount: number } | null>(null);
  const [deletingPage, setDeletingPage] = useState(false);

  const deletePageWithFieldsWork = async (pageNumber: number) => {
    if (!form) return;
    const fieldsOnPage = form.fields.filter(f => f.page_number === pageNumber);
    try {
      // Delete all fields on this page
      await Promise.all(fieldsOnPage.map(f => FormService.deleteField(f.id)));

      // Update page numbers for fields after this page
      const fieldsToUpdate = form.fields
        .filter(f => f.page_number > pageNumber)
        .map(f => ({
          id: f.id,
          display_order: f.display_order,
          page_number: f.page_number - 1
        }));

      if (fieldsToUpdate.length > 0) {
        await FormService.updateFieldPositions(fieldsToUpdate);
      }

      // Persist the smaller count too, or the deleted page returns on reload.
      if (form?.id) {
        await FormService.updateForm({ id: form.id, page_count: Math.max(1, totalPages - 1) });
      }
      setTotalPages(prev => prev - 1);
      setPageOrder(prev => prev.filter(p => p !== pageNumber).map(p => p > pageNumber ? p - 1 : p));
      if (currentPage >= pageNumber && currentPage > 1) {
        setCurrentPage(prev => prev - 1);
      }

      await fetchForm();

      toast({ title: 'Page deleted' });
    } catch (error) {
      console.error('Error deleting page:', error);
      toast({
        title: 'Delete failed',
        description: error instanceof Error ? error.message : 'Failed to delete page',
        variant: 'destructive',
      });
    }
  };

  const confirmDeletePage = async () => {
    if (!deletePagePending) return;
    setDeletingPage(true);
    try {
      await deletePageWithFieldsWork(deletePagePending.pageNumber);
      setDeletePagePending(null);
    } finally {
      setDeletingPage(false);
    }
  };

  const handleDeletePage = async (pageNumber: number) => {
    if (totalPages === 1) {
      toast({
        title: 'Cannot delete the only page',
        variant: 'destructive',
      });
      return;
    }

    if (!form) return;

    const fieldsOnPage = form.fields.filter(f => f.page_number === pageNumber);

    if (fieldsOnPage.length > 0) {
      // Defer to the destructive Dialog — work runs in confirmDeletePage.
      setDeletePagePending({ pageNumber, fieldCount: fieldsOnPage.length });
      return;
    }

    {
      // Empty page, just remove it
      const fieldsToUpdate = form.fields
        .filter(f => f.page_number > pageNumber)
        .map(f => ({
          id: f.id,
          display_order: f.display_order,
          page_number: f.page_number - 1
        }));

      try {
        if (fieldsToUpdate.length > 0) {
          await FormService.updateFieldPositions(fieldsToUpdate);
        }

        if (form?.id) {
          await FormService.updateForm({ id: form.id, page_count: Math.max(1, totalPages - 1) });
        }
        setTotalPages(prev => prev - 1);
        setPageOrder(prev => prev.filter(p => p !== pageNumber).map(p => p > pageNumber ? p - 1 : p));
        if (currentPage >= pageNumber && currentPage > 1) {
          setCurrentPage(prev => prev - 1);
        }

        await fetchForm();

        toast({ title: 'Page deleted' });
      } catch (error) {
        console.error('Error deleting page:', error);
        toast({
          title: 'Delete failed',
          description: error instanceof Error ? error.message : 'Failed to delete page',
          variant: 'destructive',
        });
      }
    }
  };

  if (loading) {
    // Structural skeleton mirrors the loaded layout: back link + PageHeader
    // + meta row + tabs + the build-tab Card (info block + page tabs + fields).
    return (
      <div className="space-y-6">
        <Skeleton className="h-3 w-28" />
        <PageHeader
          icon={ClipboardList}
          title="Form Editor"
          kicker="Logistics · Forms · Editor"
          kickerDot="sky"
        />
        <div className="flex items-center gap-2 -mt-3">
          <Skeleton className="h-5 w-16 rounded-full" />
          <Skeleton className="h-3 w-32" />
        </div>
        <div className="section-head first flex items-center gap-3">
          <span className="dot bg-brand/30" />
          <Skeleton className="h-3 w-24" />
          <span className="flex-1 h-px bg-cream-200" />
          <Skeleton className="h-3 w-32" />
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-9 w-20" />
          <Skeleton className="h-9 w-24" />
          <Skeleton className="h-9 w-28" />
        </div>
        <Card className="border-cream-200">
          <CardHeader>
            <Skeleton className="h-8 w-1/3 mb-3" />
            <Skeleton className="h-4 w-2/3" />
            <div className="flex items-center justify-between mt-6 pt-4 border-t border-cream-100">
              <div className="flex gap-2">
                {Array.from({ length: 3 }).map((_, i) => (
                  <Skeleton key={i} className="h-9 w-24 rounded-md" />
                ))}
              </div>
              <div className="flex gap-2">
                <Skeleton className="h-9 w-24" />
                <Skeleton className="h-9 w-24" />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-6">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="space-y-2">
                  <Skeleton className="h-4 w-1/4" />
                  <Skeleton className="h-9 w-full rounded-md" />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!form) return null;

  return (
    <div className="space-y-6">
        {/* Back affordance */}
        <button
          type="button"
          onClick={() => router.push('/forms')}
          className="inline-flex items-center text-xs text-ink-warm-500 hover:text-brand transition-colors w-fit"
        >
          <ArrowLeft className="h-3 w-3 mr-1" />
          Back to Forms
        </button>

        <PageHeader
          icon={ClipboardList}
          title={form.name}
          kicker="Logistics · Forms · Editor"
          kickerDot="sky"
          actions={form.status === 'published' ? (
            <>
              <Button variant="outline" onClick={handleCopyShareLink}>
                {copiedLink ? <CheckCircle2 className="h-4 w-4 mr-2 text-emerald-600" /> : <Copy className="h-4 w-4 mr-2" />}
                Copy Link
              </Button>
              <Button variant="outline" onClick={handleOpenConnectDialog}>
                {form.subdomain_enabled ? <Globe className="h-4 w-4 mr-2 text-emerald-600" /> : <LinkIcon className="h-4 w-4 mr-2" />}
                Connect
              </Button>
              <Button variant="outline" onClick={handleOpenShareLink}>
                <ExternalLink className="h-4 w-4 mr-2" />
                Open
              </Button>
            </>
          ) : undefined}
        />

        {/* Status + created date meta (was inside the custom header) */}
        <div className="flex items-center gap-2 -mt-3">
          <StatusBadge tone={FORM_STATUS_TONES[form.status] ?? 'neutral'}>
            {titleCase(form.status)}
          </StatusBadge>
          <span className="text-sm text-ink-warm-500">
            Created {formatDate(form.created_at)}
          </span>
        </div>

        {/* Tabs — v11 chrome */}
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="bg-cream-100 p-1 h-auto border border-cream-200">
            <TabsTrigger
              value="build"
              className="data-[state=active]:bg-white data-[state=active]:text-brand data-[state=active]:shadow-card text-sm px-4 py-2 flex items-center gap-2"
            >
              <Edit className="h-4 w-4" />
              Build
            </TabsTrigger>
            <TabsTrigger
              value="preview"
              className="data-[state=active]:bg-white data-[state=active]:text-brand data-[state=active]:shadow-card text-sm px-4 py-2 flex items-center gap-2"
            >
              <Eye className="h-4 w-4" />
              Preview
            </TabsTrigger>
            <TabsTrigger
              value="responses"
              className="data-[state=active]:bg-white data-[state=active]:text-brand data-[state=active]:shadow-card text-sm px-4 py-2 flex items-center gap-2"
            >
              <FileText className="h-4 w-4" />
              Responses
              <span className="ml-1 text-xs bg-brand-light text-brand px-2 py-0.5 rounded-full pointer-events-none tabular-nums">
                {responses.length}
              </span>
            </TabsTrigger>
          </TabsList>

          {/* Build Tab */}
          <TabsContent value="build" className="space-y-6">
            <SectionHeader
              label="Build"
              dot="brand"
              counter={`Page ${currentPage} of ${totalPages} · ${form.fields.filter(f => f.page_number === currentPage).length} field${form.fields.filter(f => f.page_number === currentPage).length === 1 ? '' : 's'}`}
              first
            />
            <Card className="border-cream-200">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="flex-1">
                    {isEditingInfo ? (
                      <div className="space-y-3">
                        <div>
                          <Label className="text-sm text-ink-warm-700">Form Name <RequiredAsterisk /></Label>
                          <Input value={editedName} onChange={(e) => setEditedName(e.target.value)} className="focus-brand text-2xl font-bold h-auto py-2" />
                        </div>
                        <div>
                          <Label className="text-sm text-ink-warm-700">Description</Label>
                          <Textarea value={editedDescription} onChange={(e) => setEditedDescription(e.target.value)} rows={2} className="focus-brand" />
                        </div>
                        <div>
                          <Label className="text-sm text-ink-warm-700">Message after submitting</Label>
                          <Textarea
                            value={editedThankYou}
                            onChange={(e) => setEditedThankYou(e.target.value)}
                            rows={3}
                            placeholder="Your response has been submitted successfully."
                            className="focus-brand"
                          />
                          <p className="mt-1 text-xs text-ink-warm-500">
                            Shown under &ldquo;Thank you!&rdquo; once the form is submitted. Leave blank for the default.
                          </p>
                        </div>
                        <div>
                          <Label className="text-sm text-ink-warm-700">Message when someone doesn&apos;t qualify</Label>
                          <Textarea
                            value={editedGateFail}
                            onChange={(e) => setEditedGateFail(e.target.value)}
                            rows={3}
                            placeholder={DEFAULT_GATE_FAIL_MESSAGE}
                            className="focus-brand"
                          />
                          <p className="mt-1 text-xs text-ink-warm-500">
                            Shown when an answer to a qualifying question doesn&apos;t pass. Leave blank for the default.
                          </p>
                        </div>
                        <div className="flex items-center gap-4">
                          <div>
                            <Label className="text-sm text-ink-warm-700">Status</Label>
                            <Select value={editedStatus} onValueChange={(value) => setEditedStatus(value as FormStatus)}>
                              <SelectTrigger className="focus-brand w-[140px]">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="draft">Draft</SelectItem>
                                <SelectItem value="published">Published</SelectItem>
                                <SelectItem value="closed">Inactive</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="flex gap-2 mt-5">
                            <Button variant="outline" size="sm" onClick={() => setIsEditingInfo(false)}>
                              Cancel
                            </Button>
                            <Button variant="brand" size="sm" onClick={handleSaveInfo} disabled={isSavingInfo}>
                              <Save className="h-4 w-4 mr-2" />
                              Save
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <CardTitle className="text-2xl">{form.name}</CardTitle>
                        {form.description && (
                          <p className="text-ink-warm-700 mt-2">{form.description}</p>
                        )}
                        <div className="flex items-center gap-3 mt-3">
                          <StatusBadge tone={FORM_STATUS_TONES[form.status] ?? 'neutral'}>
                            {titleCase(form.status)}
                          </StatusBadge>
                          <Button variant="ghost" size="sm" onClick={() => setIsEditingInfo(true)} className="text-ink-warm-500 h-7">
                            <Edit className="h-3 w-3 mr-1" />
                            Edit Info
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                  {totalPages > 1 && (
                    <div className="text-sm text-ink-warm-500">
                      Page {currentPage} of {totalPages}
                    </div>
                  )}
                </div>

                {/* Page Navigation and Actions */}
                <div className="flex items-center justify-between mt-6 pt-4 border-t border-cream-100">
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={handlePageDragEnd}
                  >
                    <SortableContext
                      items={pageOrder.map(p => `page-${p}`)}
                      strategy={horizontalListSortingStrategy}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        {pageOrder.map((pageNum) => {
                          const fieldsOnPage = form.fields.filter(f => f.page_number === pageNum).length;
                          return (
                            <SortablePageTab
                              key={pageNum}
                              pageNum={pageNum}
                              currentPage={currentPage}
                              fieldsCount={fieldsOnPage}
                              totalPages={totalPages}
                              onPageClick={setCurrentPage}
                              onDeletePage={handleDeletePage}
                            />
                          );
                        })}
                      </div>
                    </SortableContext>
                  </DndContext>
                  <div className="flex gap-2">
                    <Button onClick={handleAddPage} variant="outline" size="sm">
                      <Plus className="h-4 w-4 mr-1" />
                      Add Page
                    </Button>
                    <Button
                      onClick={() => handleOpenFieldDialog()}
                      variant="brand"
                      size="sm"
                    >
                      <Plus className="h-4 w-4 mr-1" />
                      Add Field
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {/* Thank You Page Section - Only show on last page */}
                {currentPage === totalPages && totalPages > 1 && (
                  <div className="mb-6 pb-6 border-b border-cream-100">
                    <div className="flex items-center gap-3">
                      <Checkbox
                        checked={form.enable_thank_you_page || false}
                        onCheckedChange={async (checked) => {
                          if (!form?.id) return;
                          try {
                            await FormService.updateForm({
                              id: form.id,
                              enable_thank_you_page: checked as boolean,
                            });
                            setForm(prev => prev ? { ...prev, enable_thank_you_page: checked as boolean } : null);
                            toast({
                              title: checked ? 'Thank you page enabled' : 'Thank you page disabled',
                              description: checked ? 'Submit button will appear on the previous page.' : undefined,
                            });
                          } catch (error) {
                            toast({
                              title: 'Update failed',
                              description: error instanceof Error ? error.message : 'Failed to update thank you page setting',
                              variant: 'destructive',
                            });
                          }
                        }}
                      />
                      <div>
                        <Label className="text-base font-semibold">Make this a Thank You Page</Label>
                        <p className="text-sm text-ink-warm-500">Submit form on previous page and show this page after submission</p>
                      </div>
                    </div>
                  </div>
                )}
                <div className="space-y-6">
                  {(() => {
                    const fieldsOnCurrentPage = form.fields
                      .filter(f => f.page_number === currentPage)
                      .sort((a, b) => a.display_order - b.display_order);

                    if (fieldsOnCurrentPage.length === 0) {
                      return (
                        <EmptyState
                          icon={FileText}
                          title="No fields on this page yet"
                          description="Add your first field to start building this page."
                        >
                          <Button onClick={() => handleOpenFieldDialog()} variant="brand">
                            <Plus className="h-4 w-4 mr-2" />
                            Add First Field
                          </Button>
                        </EmptyState>
                      );
                    }

                    return (
                      <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragEnd={handleDragEnd}
                      >
                        <SortableContext
                          items={fieldsOnCurrentPage.map(f => f.id)}
                          strategy={verticalListSortingStrategy}
                        >
                          <div className="space-y-6">
                            {fieldsOnCurrentPage.map((field) => (
                              <SortableFieldItem
                                key={field.id}
                                field={field}
                                handleOpenFieldDialog={handleOpenFieldDialog}
                                handleDeleteField={handleDeleteField}
                                editingFieldId={inlineEditingFieldId}
                                setEditingFieldId={setInlineEditingFieldId}
                                onSaveField={handleInlineSaveField}
                              />
                            ))}
                          </div>
                        </SortableContext>
                      </DndContext>
                    );
                  })()}
                </div>

                {/* Page Navigation */}
                {totalPages > 1 && (
                  <div className="flex items-center justify-between mt-8 pt-6 border-t border-cream-100">
                    <Button
                      variant="outline"
                      onClick={() => setCurrentPage(prev => prev - 1)}
                      disabled={currentPage === 1}
                    >
                      Previous
                    </Button>
                    <div className="text-sm text-ink-warm-700">
                      Page {currentPage} of {totalPages}
                    </div>
                    <Button
                      onClick={() => setCurrentPage(prev => prev + 1)}
                      disabled={currentPage === totalPages}
                      variant="brand"
                    >
                      {form.enable_thank_you_page
                        ? (currentPage === totalPages - 1 ? 'Submit' : currentPage === totalPages ? 'Done' : 'Next')
                        : (currentPage === totalPages ? 'Submit' : 'Next')}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Preview Tab */}
          <TabsContent value="preview" className="space-y-6">
            <SectionHeader
              label="Preview"
              dot="brand"
              counter={`Page ${currentPage} of ${totalPages}`}
              first
            />
            <Card className="border-cream-200">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-2xl">{form.name}</CardTitle>
                    {form.description && (
                      <p className="text-ink-warm-700 mt-2">{form.description}</p>
                    )}
                  </div>
                  {totalPages > 1 && (
                    <div className="text-sm text-ink-warm-500">
                      Page {currentPage} of {totalPages}
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <div className="space-y-6">
                  {(() => {
                    const fieldsOnCurrentPage = form.fields
                      .filter(f => f.page_number === currentPage)
                      .sort((a, b) => a.display_order - b.display_order);

                    if (fieldsOnCurrentPage.length === 0) {
                      return (
                        <EmptyState
                          icon={FileText}
                          title="No fields on this page"
                          description="Add fields in the Build tab to see them here."
                        />
                      );
                    }

                    return fieldsOnCurrentPage.map((field) => {
                      // Render different field types
                      if (field.field_type === 'section') {
                        return (
                          <div key={field.id} className="border-b-2 border-cream-300 pb-2">
                            <div className="font-semibold text-ink-warm-900" style={{ whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: field.label }} />
                          </div>
                        );
                      }

                      if (field.field_type === 'description') {
                        return (
                          <div key={field.id}>
                            <div className="text-ink-warm-700" style={{ whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: field.label }} />
                          </div>
                        );
                      }

                      if (field.field_type === 'link') {
                        try {
                          const linkUrl = (Array.isArray(field.options) && field.options.length > 0) ? field.options[0] : '';
                          const linkTitle = field.label ? String(field.label).replace(/<[^>]*>/g, '').trim() || 'Embedded content' : 'Embedded content';

                          if (!linkUrl) {
                            return null;
                          }

                          return (
                            <div key={field.id} className="space-y-2">
                              {field.label && typeof field.label === 'string' && (
                                <div className="font-medium text-ink-warm-900" dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                              )}
                              <div className="w-full border border-cream-200 rounded-lg overflow-hidden bg-cream-50">
                                <iframe
                                  src={linkUrl}
                                  className="w-full"
                                  style={{ height: '600px', border: 'none' }}
                                  title={linkTitle}
                                  allowFullScreen
                                />
                              </div>
                            </div>
                          );
                        } catch (error) {
                          console.error('Error rendering link field:', error);
                          return null;
                        }
                      }

                      if (field.field_type === 'text' || field.field_type === 'email' || field.field_type === 'number') {
                        return (
                          <div key={field.id} className="space-y-2">
                            <Label>
                              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                              {field.required && <span className="text-rose-500 ml-1">*</span>}
                            </Label>
                            {field.allow_multiple ? (
                              <div className="flex gap-2">
                                <Input
                                  type={field.field_type}
                                  placeholder={`Enter ${field.label.replace(/<[^>]*>/g, '').toLowerCase()}...`}
                                  className="focus-brand flex-1"
                                  disabled
                                />
                                <Button variant="brand" type="button" disabled>
                                  +
                                </Button>
                              </div>
                            ) : (
                              <Input
                                type={field.field_type}
                                placeholder={`Enter ${field.label.replace(/<[^>]*>/g, '').toLowerCase()}...`}
                                className="focus-brand"
                                disabled
                              />
                            )}
                            {field.allow_attachments && (
                              <div className="border-2 border-dashed border-cream-300 rounded-lg p-4 text-center bg-cream-50">
                                <div className="flex items-center justify-center gap-2">
                                  <Upload className="w-4 h-4 text-ink-warm-500" />
                                  <p className="text-sm text-ink-warm-500">Drag files here or click to upload</p>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      }

                      if (field.field_type === 'textarea') {
                        return (
                          <div key={field.id} className="space-y-2">
                            <Label>
                              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                              {field.required && <span className="text-rose-500 ml-1">*</span>}
                            </Label>
                            {field.allow_multiple ? (
                              <div className="flex gap-2">
                                <Textarea
                                  rows={4}
                                  placeholder={`Enter ${field.label.replace(/<[^>]*>/g, '').toLowerCase()}...`}
                                  className="focus-brand flex-1"
                                  disabled
                                />
                                <Button variant="brand" type="button" disabled>
                                  +
                                </Button>
                              </div>
                            ) : (
                              <Textarea
                                rows={4}
                                placeholder={`Enter ${field.label.replace(/<[^>]*>/g, '').toLowerCase()}...`}
                                className="focus-brand"
                                disabled
                              />
                            )}
                            {field.allow_attachments && (
                              <div className="border-2 border-dashed border-cream-300 rounded-lg p-4 text-center bg-cream-50">
                                <div className="flex items-center justify-center gap-2">
                                  <Upload className="w-4 h-4 text-ink-warm-500" />
                                  <p className="text-sm text-ink-warm-500">Drag files here or click to upload</p>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      }

                      if (field.field_type === 'select') {
                        return (
                          <div key={field.id} className="space-y-2">
                            <Label>
                              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                              {field.required && <span className="text-rose-500 ml-1">*</span>}
                            </Label>
                            <Select disabled>
                              <SelectTrigger className="focus-brand">
                                <SelectValue placeholder="Select an option..." />
                              </SelectTrigger>
                              <SelectContent>
                                {field.options?.map((option, idx) => (
                                  <SelectItem key={idx} value={option}>{option}</SelectItem>
                                ))}
                                {field.include_other && (
                                  <SelectItem value="__OTHER__">Other</SelectItem>
                                )}
                              </SelectContent>
                            </Select>
                          </div>
                        );
                      }

                      if (field.field_type === 'radio') {
                        return (
                          <div key={field.id} className="space-y-2">
                            <Label>
                              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                              {field.required && <span className="text-rose-500 ml-1">*</span>}
                            </Label>
                            <div className="space-y-2">
                              {field.options?.map((option, idx) => (
                                <div key={idx} className="flex items-center space-x-2">
                                  <input type="radio" disabled className="h-4 w-4" />
                                  <Label className="text-sm font-normal">{option}</Label>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      }

                      if (field.field_type === 'checkbox') {
                        return (
                          <div key={field.id} className="space-y-2">
                            <Label>
                              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                              {field.required && <span className="text-rose-500 ml-1">*</span>}
                            </Label>
                            <div className="space-y-2">
                              {field.options?.map((option, idx) => (
                                <div key={idx} className="flex items-center space-x-2">
                                  <Checkbox disabled />
                                  <Label className="text-sm font-normal">{option}</Label>
                                </div>
                              ))}
                              {field.include_other && (
                                <div className="flex items-center space-x-2">
                                  <Checkbox disabled />
                                  <Label className="text-sm font-normal">Other</Label>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      }

                      if (field.field_type === 'date') {
                        return (
                          <div key={field.id} className="space-y-2">
                            <Label>
                              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                              {field.required && <span className="text-rose-500 ml-1">*</span>}
                            </Label>
                            {/* Form-builder preview: native date input matches what
                                public form viewers see. lint-conventions: disable-next-line no-input-type-date */}
                            <Input type="date" className="focus-brand" disabled />
                          </div>
                        );
                      }

                      return null;
                    });
                  })()}
                </div>

                {/* Page Navigation */}
                {totalPages > 1 && (
                  <div className="flex items-center justify-between mt-8 pt-6 border-t border-cream-100">
                    <Button
                      variant="outline"
                      onClick={() => setCurrentPage(prev => prev - 1)}
                      disabled={currentPage === 1}
                    >
                      Previous
                    </Button>
                    <div className="text-sm text-ink-warm-700">
                      Page {currentPage} of {totalPages}
                    </div>
                    <Button
                      onClick={() => setCurrentPage(prev => prev + 1)}
                      disabled={currentPage === totalPages}
                      variant="brand"
                    >
                      {form.enable_thank_you_page
                        ? (currentPage === totalPages - 1 ? 'Submit' : currentPage === totalPages ? 'Done' : 'Next')
                        : (currentPage === totalPages ? 'Submit' : 'Next')}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Responses Tab */}
          <TabsContent value="responses" className="space-y-6">
            <SectionHeader
              label="Responses"
              dot="brand"
              counter={`${responses.length} response${responses.length === 1 ? '' : 's'}`}
              first
            />
            <Card className="border-cream-200">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>Responses ({responses.length})</CardTitle>
                  {responses.length > 0 && (
                    <Button onClick={handleExportCSV} variant="outline">
                      <Download className="h-4 w-4 mr-2" />
                      Export CSV
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {loadingResponses ? (
                  <div className="space-y-2">
                    {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 w-full rounded-md" />)}
                  </div>
                ) : responses.length === 0 ? (
                  <EmptyState
                    icon={FileText}
                    title="No responses yet"
                    description="Responses will appear here once the form is submitted."
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-cream-50/80 hover:bg-cream-50/80 border-b border-cream-200">
                        <TableHead className="py-2.5 px-5 text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-warm-500">Submitted</TableHead>
                        <TableHead className="py-2.5 px-5 text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-warm-500">Name</TableHead>
                        <TableHead className="py-2.5 px-5 text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-warm-500">Email</TableHead>
                        <TableHead className="py-2.5 px-5 text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-warm-500">Client</TableHead>
                        <TableHead className="py-2.5 px-5 text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-warm-500">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {responses.map((response) => (
                        <TableRow key={response.id} className="border-cream-100 row-accent">
                          <TableCell className="py-3.5 px-5">
                            {formatDateTime(response.submitted_at)}
                          </TableCell>
                          <TableCell className="py-3.5 px-5">{response.submitted_by_name || '-'}</TableCell>
                          <TableCell className="py-3.5 px-5">{response.submitted_by_email || '-'}</TableCell>
                          <TableCell className="py-3.5 px-5">
                            {response.client_name ? (
                              <div className="flex items-center gap-1.5">
                                <StatusBadge tone="brand">
                                  <Building2 className="h-3 w-3 mr-1" />
                                  {response.client_name}
                                </StatusBadge>
                                <Button variant="ghost" size="sm" className="h-5 w-5 p-0 text-ink-warm-400 hover:text-rose-500" onClick={() => handleUnlinkClient(response.id)} title="Unlink client">
                                  <X className="h-3 w-3" />
                                </Button>
                              </div>
                            ) : (
                              <Popover open={linkingResponseId === response.id} onOpenChange={(open) => { if (!open) { setLinkingResponseId(null); } }}>
                                <PopoverTrigger asChild>
                                  <Button variant="ghost" size="sm" className="text-xs text-ink-warm-400 h-7 px-2" onClick={() => { setLinkingResponseId(response.id); fetchClients(); }}>
                                    <LinkIcon className="h-3 w-3 mr-1" />
                                    Link Client
                                  </Button>
                                </PopoverTrigger>
                                <PopoverContent className="w-64 p-0 z-[90]" align="start">
                                  <Command>
                                    <CommandInput placeholder="Search clients..." />
                                    <CommandList>
                                      <CommandEmpty>No clients found.</CommandEmpty>
                                      <CommandGroup>
                                        {allClients.map(client => (
                                          <CommandItem key={client.id} value={`${client.name} ${client.email}`} onSelect={() => handleLinkClient(response.id, client.id)}>
                                            <Building2 className="mr-2 h-4 w-4 text-ink-warm-400" />
                                            <div>
                                              <div className="font-medium text-sm">{client.name}</div>
                                              {client.email && <div className="text-xs text-ink-warm-500">{client.email}</div>}
                                            </div>
                                          </CommandItem>
                                        ))}
                                      </CommandGroup>
                                    </CommandList>
                                  </Command>
                                </PopoverContent>
                              </Popover>
                            )}
                          </TableCell>
                          <TableCell className="py-3.5 px-5">
                            <div className="flex gap-2">
                              <Button variant="outline" size="sm" onClick={() => handleViewResponse(response)} title="View response">
                                <Eye className="h-4 w-4" />
                              </Button>
                              <Button variant="outline" size="sm" onClick={() => handleDownloadPDF(response)} title="Download PDF">
                                <Download className="h-4 w-4" />
                              </Button>
                              <Button variant="outline" size="sm" onClick={() => handleDeleteResponse(response.id)} title="Delete response">
                                <Trash2 className="h-4 w-4 text-rose-600" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Field Editor Dialog */}
        <Dialog open={isFieldDialogOpen} onOpenChange={setIsFieldDialogOpen}>
          <DialogContent className="max-w-md max-h-[85vh] flex flex-col">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                {editingField ? <Pencil className="h-4 w-4 text-brand" /> : <Plus className="h-4 w-4 text-brand" />}
                {editingField ? 'Edit Field' : 'Add Field'}
              </DialogTitle>
            </DialogHeader>
            <div className="flex-1 overflow-y-auto px-1 space-y-4 py-2">
              <div>
                <Label>Field Type <RequiredAsterisk /></Label>
                <Select value={fieldForm.field_type} onValueChange={(value) => setFieldForm(prev => ({ ...prev, field_type: value as FieldType }))}>
                  <SelectTrigger className="focus-brand">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="section">Section Header</SelectItem>
                    <SelectItem value="description">Description Text</SelectItem>
                    <SelectItem value="link">Link</SelectItem>
                    <SelectItem value="text">Short Text</SelectItem>
                    <SelectItem value="textarea">Long Text</SelectItem>
                    <SelectItem value="email">Email</SelectItem>
                    <SelectItem value="number">Number</SelectItem>
                    <SelectItem value="select">Dropdown</SelectItem>
                    <SelectItem value="radio">Multiple Choice</SelectItem>
                    <SelectItem value="checkbox">Checkboxes</SelectItem>
                    <SelectItem value="date">Date</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Label <RequiredAsterisk /></Label>
                <div className="space-y-2">
                  <div className="flex gap-1 mb-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (!labelInputRef.current) return;
                        labelInputRef.current.focus();
                        document.execCommand('bold', false);
                      }}
                      title="Bold"
                    >
                      <Bold className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (!labelInputRef.current) return;
                        labelInputRef.current.focus();
                        document.execCommand('italic', false);
                      }}
                      title="Italic"
                    >
                      <Italic className="h-4 w-4" />
                    </Button>
                    <div className="relative">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          saveSelection();
                          setShowColorPicker(!showColorPicker);
                        }}
                        title="Text Color"
                      >
                        <Palette className="h-4 w-4" />
                      </Button>
                      {showColorPicker && !showCustomColorPicker && (
                        <div className="absolute top-full mt-1 left-0 z-50 bg-white border border-cream-200 rounded-lg shadow-lg p-3 w-64">
                          <div className="flex justify-between items-center mb-2">
                            <span className="text-sm font-medium">Text Color</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setShowColorPicker(false)}
                              className="h-6 w-6 p-0"
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          </div>
                          <div className="grid grid-cols-8 gap-2 mb-3">
                            {[
                              '#000000', '#374151', '#6B7280', '#9CA3AF',
                              '#EF4444', '#F59E0B', '#10B981', '#3B82F6',
                              '#8B5CF6', '#EC4899', '#F97316', '#14B8A6',
                              '#84CC16', '#EAB308', '#06B6D4', '#6366F1',
                              '#FFFFFF', '#DC2626', '#EA580C', '#3e8692'
                            ].map((color) => (
                              <button
                                key={color}
                                type="button"
                                className="w-6 h-6 rounded border-2 hover:scale-110 transition-transform"
                                style={{
                                  backgroundColor: color,
                                  borderColor: color === '#FFFFFF' ? '#D1D5DB' : color
                                }}
                                onClick={() => {
                                  applyColorToSelection(color);
                                  setShowColorPicker(false);
                                }}
                              />
                            ))}
                            {/* Custom Color Button */}
                            <button
                              type="button"
                              className="w-6 h-6 rounded border-2 hover:scale-110 transition-transform relative"
                              style={{
                                background: 'linear-gradient(135deg, #FF0000 0%, #FF7F00 14%, #FFFF00 28%, #00FF00 42%, #0000FF 56%, #4B0082 70%, #9400D3 84%, #FF0000 100%)',
                                borderColor: '#D1D5DB'
                              }}
                              onClick={() => {
                                setShowCustomColorPicker(true);
                              }}
                              title="Custom Color Picker"
                            />
                          </div>
                        </div>
                      )}
                      {showColorPicker && showCustomColorPicker && (
                        <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[101] bg-white rounded-lg shadow-xl p-4" style={{ width: '420px' }}>
                          <CustomColorPicker
                            isOpen={showCustomColorPicker}
                            onClose={() => {
                              setShowCustomColorPicker(false);
                              setShowColorPicker(false);
                            }}
                            onApply={(color) => {
                              applyColorToSelection(color);
                              setCurrentColor(color);
                              setShowCustomColorPicker(false);
                              setShowColorPicker(false);
                            }}
                            initialColor={currentColor}
                            presetColors={[
                              '#000000', '#374151', '#6B7280', '#9CA3AF',
                              '#EF4444', '#F59E0B', '#10B981', '#3B82F6',
                              '#8B5CF6', '#EC4899', '#F97316', '#14B8A6',
                              '#84CC16', '#EAB308', '#06B6D4', '#6366F1',
                              '#FFFFFF', '#DC2626', '#EA580C', '#3e8692'
                            ]}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                  <div
                    ref={labelInputRef}
                    id="field-label-input"
                    contentEditable
                    suppressContentEditableWarning
                    onInput={(e) => {
                      const html = e.currentTarget.innerHTML;
                      setFieldForm(prev => ({ ...prev, label: html }));
                    }}
                    onPaste={(e) => {
                      e.preventDefault();
                      const text = e.clipboardData.getData('text/plain');
                      document.execCommand('insertText', false, text);
                    }}
                    className="focus-brand p-2 border border-cream-200 rounded-md focus:outline-none focus:ring-2 focus:ring-brand overflow-auto"
                    style={{ whiteSpace: 'pre-wrap', wordWrap: 'break-word' }}
                  />
                </div>
              </div>
              {/* Page picker — lets the editor move an existing field
                  to another page (or pre-select the destination page for
                  a new one). Previously page_number was set silently on
                  create and frozen on edit, so re-homing a field meant
                  delete+recreate. */}
              {totalPages > 1 && (
                <div>
                  <Label>Page</Label>
                  <Select
                    value={String(fieldForm.page_number)}
                    onValueChange={(value) => setFieldForm(prev => ({ ...prev, page_number: parseInt(value, 10) || 1 }))}
                  >
                    <SelectTrigger className="focus-brand">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: totalPages }, (_, i) => i + 1).map((n) => (
                        <SelectItem key={n} value={String(n)}>Page {n}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {/* Required toggle — also shown on 'link' fields per Andy
                  2026-06-29 (link can be "must view this URL before
                  proceeding"; submission validation defers to the form
                  consumer). 'section' + 'description' stay excluded —
                  they're pure display chrome. */}
              {!['section', 'description'].includes(fieldForm.field_type) && (
                <div className="flex items-center gap-2">
                  <Checkbox checked={fieldForm.required} onCheckedChange={(checked) => setFieldForm(prev => ({ ...prev, required: checked as boolean }))} />
                  <Label>Required field</Label>
                </div>
              )}
              {fieldForm.field_type === 'link' && (
                <div>
                  <Label>URL <RequiredAsterisk /></Label>
                  <Input
                    value={fieldForm.options[0] || ''}
                    onChange={(e) => setFieldForm(prev => ({ ...prev, options: [e.target.value] }))}
                    placeholder="https://example.com"
                    className="focus-brand"
                    type="url"
                  />
                  <p className="text-xs text-ink-warm-500 mt-1">The URL this link should point to</p>
                </div>
              )}
              {['select', 'radio', 'checkbox'].includes(fieldForm.field_type) && (
                <div>
                  <Label>Options <RequiredAsterisk /></Label>
                  <div className="flex gap-2 mb-2">
                    <Input value={optionInput} onChange={(e) => setOptionInput(e.target.value)} onKeyPress={(e) => e.key === 'Enter' && (e.preventDefault(), addOption())} placeholder="Add option" className="focus-brand" />
                    <Button variant="brand" type="button" onClick={addOption} size="sm">Add</Button>
                  </div>
                  <div className="space-y-1">
                    {fieldForm.options.map((option, index) => (
                      <div key={index} className="flex items-center gap-2 p-2 border border-cream-200 rounded">
                        <span className="flex-1">{option}</span>
                        <Button variant="ghost" size="sm" onClick={() => removeOption(index)}>
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <DialogFooter className="border-t border-cream-100 pt-3 mt-0">
              <Button variant="outline" onClick={() => setIsFieldDialogOpen(false)}>Cancel</Button>
              <Button variant="brand" onClick={handleSaveField} disabled={isSavingField}>
                {isSavingField ? 'Saving...' : 'Save Field'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Response Viewer Dialog */}
        <Dialog open={isResponseDialogOpen} onOpenChange={setIsResponseDialogOpen}>
          <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-brand" />
                Response Details
              </DialogTitle>
            </DialogHeader>
            {selectedResponse && (
              <div className="flex-1 overflow-y-auto px-1 space-y-6 py-2">
                {/* Submission Info */}
                <div className="bg-cream-50 rounded-lg p-4 border border-cream-200">
                  <div className="grid grid-cols-4 gap-4">
                    <div>
                      <Label className="text-xs font-semibold text-ink-warm-700 uppercase">Submitted</Label>
                      <p className="text-sm font-medium text-ink-warm-900 mt-1">
                        {formatDateTime(selectedResponse.submitted_at)}
                      </p>
                    </div>
                    <div>
                      <Label className="text-xs font-semibold text-ink-warm-700 uppercase">Name</Label>
                      <p className="text-sm font-medium text-ink-warm-900 mt-1">
                        {selectedResponse.submitted_by_name || '-'}
                      </p>
                    </div>
                    <div>
                      <Label className="text-xs font-semibold text-ink-warm-700 uppercase">Email</Label>
                      <p className="text-sm font-medium text-ink-warm-900 mt-1">
                        {selectedResponse.submitted_by_email || '-'}
                      </p>
                    </div>
                    <div>
                      <Label className="text-xs font-semibold text-ink-warm-700 uppercase">Client</Label>
                      <p className="text-sm font-medium text-ink-warm-900 mt-1">
                        {selectedResponse.client_name ? (
                          <StatusBadge tone="brand">
                            <Building2 className="h-3 w-3 mr-1" />
                            {selectedResponse.client_name}
                          </StatusBadge>
                        ) : (
                          <span className="text-ink-warm-400">Unlinked</span>
                        )}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Form Fields */}
                <div className="space-y-4">
                  {form?.fields
                    .sort((a, b) => (a.page_number - b.page_number) || (a.display_order - b.display_order))
                    .map((field) => {
                      const value = selectedResponse.response_data[field.id];
                      const reasonKey = `${field.id}_reason`;
                      const reason = selectedResponse.response_data[reasonKey];
                      const attachmentsKey = `${field.id}_attachments`;
                      const attachments = selectedResponse.response_data[attachmentsKey];

                      // Skip display-only fields that don't collect responses
                      const displayOnlyTypes = ['section', 'description', 'link'];
                      const isDisplayOnly = displayOnlyTypes.includes(field.field_type);

                      return (
                        <div key={field.id} className="bg-white p-4 rounded-lg border border-cream-200">
                          <div className="mb-3 flex items-start gap-1">
                            <div
                              className="text-sm text-ink-warm-900 flex-1"
                              dangerouslySetInnerHTML={{ __html: field.label }}
                            />
                            {field.required && !isDisplayOnly && <span className="text-rose-500">*</span>}
                          </div>

                          {/* Value Display - Only show for actual input fields */}
                          {!isDisplayOnly && (
                            <div className="text-sm text-ink-warm-900 mt-2">
                              {/* Show the main field value */}
                              {field.field_type === 'yes_no' ? (
                                <div>
                                  <StatusBadge
                                    tone={value === 'Yes' ? 'success' : value === 'No' ? 'danger' : 'neutral'}
                                  >
                                    {value || '-'}
                                  </StatusBadge>
                                  {reason && (
                                    <div className="mt-2 pl-4 border-l-2 border-cream-300">
                                      <Label className="text-xs text-ink-warm-700">Reason:</Label>
                                      <p className="text-sm text-ink-warm-900 mt-1">{reason}</p>
                                    </div>
                                  )}
                                </div>
                              ) : Array.isArray(value) ? (
                                <div className="space-y-1">
                                  {value.length > 0 ? (
                                    value.map((item: string, idx: number) => (
                                      <div key={idx} className="flex gap-2">
                                        <span className="font-medium text-ink-warm-700">{idx + 1}.</span>
                                        <span className="text-ink-warm-900">{item}</span>
                                      </div>
                                    ))
                                  ) : (
                                    <span className="text-ink-warm-400 italic">No selection</span>
                                  )}
                                </div>
                              ) : field.field_type === 'long_text' ? (
                                <p className="whitespace-pre-wrap bg-cream-50 p-3 rounded border border-cream-200">
                                  {value || <span className="text-ink-warm-400 italic">No response</span>}
                                </p>
                              ) : (
                                <p className="font-medium">
                                  {value || <span className="text-ink-warm-400 italic">No response</span>}
                                </p>
                              )}

                              {/* Display attachments if any exist for this field */}
                              {attachments && Array.isArray(attachments) && attachments.length > 0 && (
                                <div className="mt-3 space-y-2">
                                  <p className="text-xs font-medium text-ink-warm-500 uppercase">Attachments:</p>
                                  {attachments.map((url: string, idx: number) => (
                                    <div key={idx} className="flex items-center gap-2">
                                      <a
                                        href={url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="flex items-center gap-2 text-brand hover:text-brand-dark underline text-sm"
                                      >
                                        <Upload className="h-4 w-4" />
                                        Attachment {idx + 1}
                                      </a>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={async () => {
                                          try {
                                            const response = await fetch(url);
                                            const blob = await response.blob();
                                            const downloadUrl = window.URL.createObjectURL(blob);
                                            const a = document.createElement('a');
                                            a.href = downloadUrl;
                                            a.download = `attachment-${idx + 1}`;
                                            document.body.appendChild(a);
                                            a.click();
                                            document.body.removeChild(a);
                                            window.URL.revokeObjectURL(downloadUrl);
                                          } catch (error) {
                                            console.error('Error downloading file:', error);
                                          }
                                        }}
                                        className="h-7 px-2"
                                      >
                                        <Download className="h-3 w-3" />
                                      </Button>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* Connect Subdomain Dialog */}
        <Dialog open={connectDialogOpen} onOpenChange={setConnectDialogOpen}>
          <DialogContent className="sm:max-w-md max-h-[85vh] flex flex-col">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-brand" />
                Connect to Subdomain
              </DialogTitle>
              <DialogDescription>
                Link this form to a custom subdomain URL for embedding.
              </DialogDescription>
            </DialogHeader>
            <div className="flex-1 overflow-y-auto px-1 space-y-4 py-2">
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="subdomain-enabled"
                  checked={subdomainEnabled}
                  onCheckedChange={(checked) => setSubdomainEnabled(checked as boolean)}
                />
                <Label htmlFor="subdomain-enabled" className="cursor-pointer">
                  Enable subdomain connection
                </Label>
              </div>
              {subdomainEnabled && (
                <div className="space-y-2">
                  <Label htmlFor="subdomain-url">Subdomain URL <RequiredAsterisk /></Label>
                  <Input
                    id="subdomain-url"
                    placeholder="https://forms.yourdomain.com"
                    value={subdomainUrl}
                    onChange={(e) => setSubdomainUrl(e.target.value)}
                    className="focus-brand"
                  />
                  <p className="text-xs text-ink-warm-500">
                    Enter the full URL where this form will be accessible.
                  </p>
                </div>
              )}
            </div>
            <DialogFooter className="border-t border-cream-100 pt-3 mt-0">
              <Button variant="outline" onClick={() => setConnectDialogOpen(false)}>
                Cancel
              </Button>
              <Button variant="brand" onClick={handleSaveConnect} disabled={savingConnect}>
                {savingConnect ? 'Saving...' : 'Save'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete field confirm — v11 destructive Dialog replacing the
            native confirm() that used to live in handleDeleteField.
            2026-06-05. */}
        <Dialog open={!!deleteFieldPending} onOpenChange={(open) => { if (!open) setDeleteFieldPending(null); }}>
          <DialogContent className="sm:max-w-[420px]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <Trash2 className="h-4 w-4 text-rose-500" />
                Delete Field?
              </DialogTitle>
              <DialogDescription className="text-sm text-ink-warm-700 pt-2">
                <strong>{deleteFieldPending?.label ?? ''}</strong> will be removed from the form.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="border-t border-cream-100 pt-3 mt-0">
              <Button variant="outline" onClick={() => setDeleteFieldPending(null)} disabled={deletingField}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={confirmDeleteField} disabled={deletingField}>
                <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                {deletingField ? 'Deleting…' : 'Delete'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete response confirm — v11 destructive Dialog replacing the
            native confirm() that used to live in handleDeleteResponse.
            2026-06-05. */}
        <Dialog open={!!deleteResponsePending} onOpenChange={(open) => { if (!open) setDeleteResponsePending(null); }}>
          <DialogContent className="sm:max-w-[420px]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <Trash2 className="h-4 w-4 text-rose-500" />
                Delete Response?
              </DialogTitle>
              <DialogDescription className="text-sm text-ink-warm-700 pt-2">
                This response will be permanently removed.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="border-t border-cream-100 pt-3 mt-0">
              <Button variant="outline" onClick={() => setDeleteResponsePending(null)} disabled={deletingResponse}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={confirmDeleteResponse} disabled={deletingResponse}>
                <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                {deletingResponse ? 'Deleting…' : 'Delete'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete page confirm — v11 destructive Dialog replacing the
            native confirm() that used to live in handleDeletePage.
            Only triggered when the page has fields; empty pages delete
            immediately. 2026-06-05. */}
        <Dialog open={!!deletePagePending} onOpenChange={(open) => { if (!open) setDeletePagePending(null); }}>
          <DialogContent className="sm:max-w-[420px]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                <Trash2 className="h-4 w-4 text-rose-500" />
                Delete Page?
              </DialogTitle>
              <DialogDescription className="text-sm text-ink-warm-700 pt-2">
                Page <strong>{deletePagePending?.pageNumber ?? ''}</strong> has <strong>{deletePagePending?.fieldCount ?? 0}</strong> field(s). Deleting the page will also delete those fields.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="border-t border-cream-100 pt-3 mt-0">
              <Button variant="outline" onClick={() => setDeletePagePending(null)} disabled={deletingPage}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={confirmDeletePage} disabled={deletingPage}>
                <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                {deletingPage ? 'Deleting…' : 'Delete'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
  );
}
