'use client';

import { useState, useEffect } from 'react';
import { createClient } from '@supabase/supabase-js';
import Image from 'next/image';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useSearchParams } from 'next/navigation';
import { FormService, FormWithFields, FieldType } from '@/lib/formService';
import { CheckCircle2, FileText, Loader, Calendar as CalendarIcon, Upload, ChevronLeft, ChevronRight, AlertCircle } from 'lucide-react';
import { formatDate as fmtDate } from '@/lib/dateFormat';
import { DEFAULT_GATE_FAIL_MESSAGE, failedGates } from '@/lib/formGate';

// Create a standalone Supabase client for public access
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const supabasePublic = createClient(supabaseUrl, supabaseAnonKey);

export default function PublicFormPage({ params }: { params: { id: string } }) {
  const formId = params.id;
  const searchParams = useSearchParams();
  const clientId = searchParams.get('client');
  // [2026-08-19, Andy] The post-submit "Return to your portal" button is
  // gone. It assumed the form was opened from a portal, and most are not —
  // the link gets shared directly, so the button sent people somewhere they
  // had never been and could not necessarily sign into. The honest end state
  // for a form filled from a link is that there is nowhere to go back to.
  // (Reverses the 2026-07-21 default that derived a portal URL from ?client.)
  const [form, setForm] = useState<FormWithFields | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // Qualifying question failed [Jdot/Bolt 2026-12-04] — see lib/formGate.
  const [gateFailed, setGateFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form data
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  // Inline banner shown when a submit attempt is blocked by missing required
  // fields. Distinct from `error` (which is a full-page takeover) so a failed
  // validation never replaces the form with a scary "Form Not Available" page.
  const [submitBlockedMsg, setSubmitBlockedMsg] = useState<string | null>(null);

  // ── Draft autosave ── in-progress answers persist to localStorage so a
  // closed tab doesn't lose the client's work (Andy 2026-07-20, post-Tria).
  // Keyed by the URL's form id + client param so two clients on a shared
  // device don't collide. Files can't be drafted (File objects don't
  // serialize) — after a restore the client re-attaches them.
  const draftKey = `hh_form_draft_${formId}${clientId ? `_${clientId}` : ''}`;
  const [draftRestored, setDraftRestored] = useState(false);

  // Multiple answer tracking - stores arrays of values for fields that allow multiple
  const [multipleAnswers, setMultipleAnswers] = useState<Record<string, string[]>>({});

  // Other field tracking - stores custom text for "Other" option
  const [otherFieldValues, setOtherFieldValues] = useState<Record<string, string>>({});

  // Track which fields have "Other" selected
  const [otherFieldSelected, setOtherFieldSelected] = useState<Record<string, boolean>>({});

  // Track uploaded files for fields with attachments
  const [uploadedFiles, setUploadedFiles] = useState<Record<string, File[]>>({});
  const [uploadingFiles, setUploadingFiles] = useState<Record<string, boolean>>({});

  // Track reason values for Yes/No selections
  const [yesNoReasons, setYesNoReasons] = useState<Record<string, string>>({});

  // Page navigation
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  // Date formatting helpers
  const formatDate = (dateString: string) => {
    if (!dateString) return '';
    return fmtDate(dateString);
  };

  const formatDateForInput = (date: Date | undefined) => {
    if (!date) return "";
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  const parseDateFromInput = (dateString: string) => {
    if (!dateString) return undefined;
    const [year, month, day] = dateString.split("-");
    return new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
  };

  useEffect(() => {
    fetchForm();
  }, [formId]);

  // Debounced draft write — fires 600ms after the last edit. An all-empty
  // form removes the draft instead (so "Start fresh" + no typing leaves no
  // residue). Stops entirely once submitted.
  useEffect(() => {
    if (!form || submitted || loading) return;
    const t = setTimeout(() => {
      try {
        const hasContent =
          Object.values(formData).some(v => (Array.isArray(v) ? v.length > 0 : v !== '' && v != null)) ||
          Object.values(yesNoReasons).some(Boolean) ||
          Object.values(otherFieldValues).some(Boolean);
        if (!hasContent) {
          localStorage.removeItem(draftKey);
          return;
        }
        localStorage.setItem(
          draftKey,
          JSON.stringify({
            v: 1,
            savedAt: Date.now(),
            currentPage,
            formData,
            multipleAnswers,
            otherFieldValues,
            otherFieldSelected,
            yesNoReasons,
          })
        );
      } catch { /* private mode / quota — drafting is best-effort */ }
    }, 600);
    return () => clearTimeout(t);
  }, [form, submitted, loading, formData, multipleAnswers, otherFieldValues, otherFieldSelected, yesNoReasons, currentPage, draftKey]);

  // "Start fresh" on the restore notice — wipe the draft and reset the form.
  const discardDraft = () => {
    try { localStorage.removeItem(draftKey); } catch { /* best-effort */ }
    const blank: Record<string, any> = {};
    form?.fields.forEach(field => {
      blank[field.id] = field.field_type === 'checkbox' ? [] : '';
    });
    setFormData(blank);
    setMultipleAnswers({});
    setOtherFieldValues({});
    setOtherFieldSelected({});
    setYesNoReasons({});
    setValidationErrors({});
    setCurrentPage(1);
    setDraftRestored(false);
  };

  const fetchForm = async () => {
    try {
      setLoading(true);
      const data = await FormService.getPublicForm(formId, supabasePublic);

      if (!data) {
        setError('Form not found or not published');
        return;
      }

      if (data.status === 'closed') {
        setError('This form is no longer accepting responses');
        return;
      }

      setForm(data);

      // Same rule as the editor: page count is stored on the form, because a
      // thank-you page has no fields and so leaves no trace in form_fields.
      const maxFieldPage = data.fields.reduce((max, field) => Math.max(max, field.page_number), 1);
      const maxPage = Math.max((data as any).page_count ?? 1, maxFieldPage);
      setTotalPages(maxPage);

      // Initialize form data with empty values
      const initialData: Record<string, any> = {};
      data.fields.forEach(field => {
        if (field.field_type === 'checkbox') {
          initialData[field.id] = [];
        } else {
          initialData[field.id] = '';
        }
      });
      setFormData(initialData);

      // ── Draft restore ── if the client started this form earlier on this
      // device, bring their answers back (7-day TTL). Only field ids that
      // still exist on the form are restored, so editing the form can't
      // resurrect stale answers. Best-effort: any parse/storage error just
      // means a blank form, never a broken one.
      try {
        const raw = typeof window !== 'undefined' ? localStorage.getItem(draftKey) : null;
        if (raw) {
          const draft = JSON.parse(raw);
          const fresh = typeof draft?.savedAt === 'number' && Date.now() - draft.savedAt < 7 * 24 * 60 * 60 * 1000;
          if (fresh && draft.formData && typeof draft.formData === 'object') {
            const validIds = new Set(data.fields.map(f => f.id));
            const restored: Record<string, any> = { ...initialData };
            let restoredAny = false;
            for (const [k, v] of Object.entries(draft.formData)) {
              if (validIds.has(k) && v != null && v !== '' && !(Array.isArray(v) && v.length === 0)) {
                restored[k] = v;
                restoredAny = true;
              }
            }
            if (restoredAny) {
              setFormData(restored);
              if (draft.multipleAnswers && typeof draft.multipleAnswers === 'object') setMultipleAnswers(draft.multipleAnswers);
              if (draft.otherFieldValues && typeof draft.otherFieldValues === 'object') setOtherFieldValues(draft.otherFieldValues);
              if (draft.otherFieldSelected && typeof draft.otherFieldSelected === 'object') setOtherFieldSelected(draft.otherFieldSelected);
              if (draft.yesNoReasons && typeof draft.yesNoReasons === 'object') setYesNoReasons(draft.yesNoReasons);
              if (typeof draft.currentPage === 'number') setCurrentPage(Math.min(Math.max(1, draft.currentPage), maxPage));
              setDraftRestored(true);
            }
          } else if (!fresh) {
            localStorage.removeItem(draftKey);
          }
        }
      } catch { /* corrupt or inaccessible draft — start blank */ }
    } catch (error) {
      console.error('Error fetching form:', error);
      setError('Failed to load form');
    } finally {
      setLoading(false);
    }
  };

  const validateCurrentPage = (): boolean => {
    const errors: Record<string, string> = {};

    if (!form) return false;

    // Validate only fields on current page (skip section headers and descriptions)
    const fieldsOnCurrentPage = form.fields.filter(f => f.page_number === currentPage && !['section', 'description'].includes(f.field_type));
    fieldsOnCurrentPage.forEach(field => {
      if (field.required) {
        const value = formData[field.id];
        if (!value || (Array.isArray(value) && value.length === 0)) {
          errors[field.id] = 'This field is required';
        }
      }

      // Validate email fields
      if (field.field_type === 'email' && formData[field.id]) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(formData[field.id])) {
          errors[field.id] = 'Please enter a valid email address';
        }
      }
    });

    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleNextPage = (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    if (validateCurrentPage()) {
      // Qualifying questions on this page must pass before the respondent
      // can see the rest of the form.
      if (form && failedGates(form.fields, formData, currentPage).length > 0) {
        setGateFailed(true);
        if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      setCurrentPage(prev => Math.min(prev + 1, totalPages));
      setValidationErrors({});
      setSubmitBlockedMsg(null);
    }
  };

  const handlePreviousPage = (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    setCurrentPage(prev => Math.max(prev - 1, 1));
    setValidationErrors({});
    setSubmitBlockedMsg(null);
  };

  const validateForm = (): Record<string, string> => {
    const errors: Record<string, string> = {};

    if (!form) return errors;

    // Validate required fields (skip section headers and descriptions)
    form.fields.filter(f => !['section', 'description'].includes(f.field_type)).forEach(field => {
      if (field.required) {
        const value = formData[field.id];
        if (!value || (Array.isArray(value) && value.length === 0)) {
          errors[field.id] = 'This field is required';
        }
      }

      // Validate email fields
      if (field.field_type === 'email' && formData[field.id]) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(formData[field.id])) {
          errors[field.id] = 'Please enter a valid email address';
        }
      }

      // Validate Yes/No reason fields for select fields
      if (field.field_type === 'select' && formData[field.id]) {
        const selectedValue = formData[field.id].toLowerCase();
        if (field.require_yes_reason && selectedValue === 'yes') {
          if (!yesNoReasons[field.id] || yesNoReasons[field.id].trim() === '') {
            errors[field.id] = 'Please provide a reason for selecting "Yes"';
          }
        }
        if (field.require_no_reason && selectedValue === 'no') {
          if (!yesNoReasons[field.id] || yesNoReasons[field.id].trim() === '') {
            errors[field.id] = 'Please provide a reason for selecting "No"';
          }
        }
      }
    });

    setValidationErrors(errors);
    return errors;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Validate. If anything is missing, DON'T silently no-op (the old bug: the
    // per-field error rendered on a wizard page the user wasn't looking at, so
    // the Submit button just appeared dead and clients resubmitted endlessly).
    // Instead, jump to the first page that has a problem, show a clear banner,
    // and scroll it into view.
    const errors = validateForm();
    const errorIds = Object.keys(errors);
    if (errorIds.length > 0 && form) {
      const firstInvalid = [...form.fields]
        .filter(f => errors[f.id])
        .sort((a, b) => (a.page_number - b.page_number) || (a.display_order - b.display_order))[0];
      if (firstInvalid && firstInvalid.page_number !== currentPage) {
        setCurrentPage(firstInvalid.page_number);
      }
      setSubmitBlockedMsg(
        errorIds.length === 1
          ? 'One required question still needs an answer. We’ve taken you to it — look for the field highlighted in red below.'
          : `${errorIds.length} required questions still need answers. We’ve taken you to the first one — look for the fields highlighted in red below.`
      );
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setSubmitBlockedMsg(null);

    // A single-page form (or a gate placed later) is checked again here; the
    // submit API enforces the same rule.
    if (form && failedGates(form.fields, formData).length > 0) {
      setGateFailed(true);
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    try {
      setSubmitting(true);

      // Upload files to Supabase Storage
      const responseDataWithFiles = { ...formData };

      // Add Yes/No reasons to response data
      for (const fieldId in yesNoReasons) {
        if (yesNoReasons[fieldId]) {
          responseDataWithFiles[`${fieldId}_reason`] = yesNoReasons[fieldId];
        }
      }

      for (const fieldId in uploadedFiles) {
        if (uploadedFiles[fieldId] && uploadedFiles[fieldId].length > 0) {
          const fileUrls: string[] = [];

          for (const file of uploadedFiles[fieldId]) {
            const fileExt = file.name.split('.').pop();
            const fileName = `${form!.id}/${fieldId}/${Date.now()}-${Math.random().toString(36).substring(7)}.${fileExt}`;

            const { data, error } = await supabasePublic.storage
              .from('form-attachments')
              .upload(fileName, file);

            if (error) {
              console.error('Error uploading file:', error);
              throw new Error(`Failed to upload ${file.name}`);
            }

            // Get public URL
            const { data: urlData } = supabasePublic.storage
              .from('form-attachments')
              .getPublicUrl(fileName);

            fileUrls.push(urlData.publicUrl);
          }

          // Store file URLs in response data
          responseDataWithFiles[`${fieldId}_attachments`] = fileUrls;
        }
      }

      // Thread the portal gate email through the POST body (never the URL —
      // it's PII). The server uses it to authorize the onboarding milestone
      // auto-complete for this client (audit C2). Read from the same-origin
      // portal auth cache the portal writes on sign-in.
      let gateEmail: string | undefined;
      try {
        const globalRaw = localStorage.getItem('portal_global_auth');
        if (globalRaw) {
          const parsed = JSON.parse(globalRaw);
          if (parsed?.email && typeof parsed.email === 'string') gateEmail = parsed.email;
        }
      } catch { /* no cached portal auth — milestone side-effect simply won't fire */ }

      await FormService.submitResponse(
        {
          form_id: form!.id,
          response_data: responseDataWithFiles,
          client_id: clientId || undefined,
          submitted_by_email: gateEmail,
        },
        supabasePublic
      );

      // Submission landed — the draft has served its purpose.
      try { localStorage.removeItem(draftKey); } catch { /* best-effort */ }
      setDraftRestored(false);

      // If thank you page is enabled, navigate to last page instead of showing full-page success
      if (form?.enable_thank_you_page) {
        setCurrentPage(totalPages);
      }
      setSubmitted(true);
    } catch (error: any) {
      // The submit API enforces qualifying questions too; show the same screen.
      if (error?.message === 'not_eligible') {
        setGateFailed(true);
        return;
      }
      console.error('Error submitting form:', error);
      // Show a recoverable inline banner on the form itself instead of the
      // full-page `error` takeover ("Form Not Available"). A transient network
      // hiccup or an oversized file attachment is a "try again" situation — it
      // must not read to the client as "the whole form is broken/gone". The
      // full-page `error` state stays reserved for load-time failures
      // (form not found / not published).
      const raw = typeof error?.message === 'string' ? error.message.toLowerCase() : '';
      setSubmitBlockedMsg(
        raw.includes('upload')
          ? 'We couldn’t upload one of your files — it may be too large (about 50 MB max) or the connection dropped. Remove or shrink the file, then click Submit again.'
          : 'Something went wrong submitting your form. Please check your connection and click Submit again — your answers are still here.'
      );
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleFieldChange = (fieldId: string, value: any) => {
    setFormData(prev => ({ ...prev, [fieldId]: value }));
    // Clear validation error when user starts typing
    if (validationErrors[fieldId]) {
      setValidationErrors(prev => {
        const newErrors = { ...prev };
        delete newErrors[fieldId];
        return newErrors;
      });
    }
    // Any edit means the user is fixing things — retire the submit-blocked banner.
    if (submitBlockedMsg) setSubmitBlockedMsg(null);
  };

  const handleCheckboxChange = (fieldId: string, option: string, checked: boolean) => {
    setFormData(prev => {
      const currentValues = prev[fieldId] || [];
      if (checked) {
        return { ...prev, [fieldId]: [...currentValues, option] };
      } else {
        return { ...prev, [fieldId]: currentValues.filter((v: string) => v !== option) };
      }
    });
  };

  const renderField = (field: any) => {
    const hasError = validationErrors[field.id];

    switch (field.field_type as FieldType) {
      case 'text':
      case 'email':
      case 'number':
        if (field.allow_multiple) {
          const answers = multipleAnswers[field.id] || [''];
          return (
            <div key={field.id} className="space-y-2">
              <Label htmlFor={field.id}>
                <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                {field.required && <span className="text-rose-500 ml-1">*</span>}
              </Label>
              {answers.map((answer, index) => (
                <div key={index} className="flex gap-2 items-center">
                  <span className="text-gray-600 font-medium min-w-[24px]">{index + 1}.</span>
                  <Input
                    type={field.field_type}
                    value={answer}
                    onChange={(e) => {
                      const newAnswers = [...answers];
                      newAnswers[index] = e.target.value;
                      setMultipleAnswers(prev => ({ ...prev, [field.id]: newAnswers }));
                      handleFieldChange(field.id, newAnswers.filter(a => a.trim()));
                    }}
                    className={`focus-brand flex-1 ${hasError ? 'border-rose-500' : ''}`}
                  />
                  {index === answers.length - 1 && (
                    <Button type="button" variant="brand" onClick={() => { setMultipleAnswers(prev => ({ ...prev, [field.id]: [...answers, ''] })); }}>
                      +
                    </Button>
                  )}
                  {answers.length > 1 && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        const newAnswers = answers.filter((_, i) => i !== index);
                        setMultipleAnswers(prev => ({ ...prev, [field.id]: newAnswers }));
                        handleFieldChange(field.id, newAnswers.filter(a => a.trim()));
                      }}
                      className="hover:bg-rose-50 hover:text-rose-700"
                    >
                      ×
                    </Button>
                  )}
                </div>
              ))}
              {hasError && <p className="text-sm text-rose-500">{hasError}</p>}
            </div>
          );
        }
        return (
          <div key={field.id} className="space-y-2">
            <Label htmlFor={field.id}>
              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              {field.required && <span className="text-rose-500 ml-1">*</span>}
            </Label>
            <Input
              id={field.id}
              type={field.field_type}
              value={formData[field.id] || ''}
              onChange={(e) => handleFieldChange(field.id, e.target.value)}
              className={`focus-brand ${hasError ? 'border-rose-500' : ''}`}
            />
            {field.allow_attachments && (
              <div className="space-y-2">
                <div
                  className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center bg-gray-50 hover:bg-gray-100 transition-colors cursor-pointer"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.currentTarget.classList.add('border-brand', 'bg-blue-50');
                  }}
                  onDragLeave={(e) => {
                    e.currentTarget.classList.remove('border-brand', 'bg-blue-50');
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.currentTarget.classList.remove('border-brand', 'bg-blue-50');
                    const files = Array.from(e.dataTransfer.files);
                    if (files.length > 0) {
                      setUploadedFiles(prev => ({
                        ...prev,
                        [field.id]: [...(prev[field.id] || []), ...files]
                      }));
                    }
                  }}
                  onClick={() => {
                    const input = document.getElementById(`file-${field.id}`) as HTMLInputElement;
                    input?.click();
                  }}
                >
                  <div className="flex items-center justify-center gap-2">
                    <Upload className="w-4 h-4 text-gray-500" />
                    <p className="text-sm text-gray-500">Drag files here or click to upload</p>
                  </div>
                  <Input
                    id={`file-${field.id}`}
                    type="file"
                    multiple
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []);
                      if (files.length > 0) {
                        setUploadedFiles(prev => ({
                          ...prev,
                          [field.id]: [...(prev[field.id] || []), ...files]
                        }));
                      }
                    }}
                    className="hidden"
                  />
                </div>
                {uploadedFiles[field.id] && uploadedFiles[field.id].length > 0 && (
                  <div className="space-y-1">
                    {uploadedFiles[field.id].map((file, index) => (
                      <div key={index} className="flex items-center justify-between text-sm bg-gray-50 p-2 rounded">
                        <span className="text-gray-700">{file.name}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setUploadedFiles(prev => ({
                              ...prev,
                              [field.id]: prev[field.id].filter((_, i) => i !== index)
                            }));
                          }}
                          className="h-6 w-6 p-0 hover:bg-rose-50 hover:text-rose-700"
                        >
                          ×
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {hasError && <p className="text-sm text-rose-500">{hasError}</p>}
          </div>
        );

      case 'textarea':
        if (field.allow_multiple) {
          const answers = multipleAnswers[field.id] || [''];
          return (
            <div key={field.id} className="space-y-2">
              <Label htmlFor={field.id}>
                <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
                {field.required && <span className="text-rose-500 ml-1">*</span>}
              </Label>
              {answers.map((answer, index) => (
                <div key={index} className="flex gap-2 items-start">
                  <span className="text-gray-600 font-medium min-w-[24px] mt-2">{index + 1}.</span>
                  <Textarea
                    value={answer}
                    onChange={(e) => {
                      const newAnswers = [...answers];
                      newAnswers[index] = e.target.value;
                      setMultipleAnswers(prev => ({ ...prev, [field.id]: newAnswers }));
                      handleFieldChange(field.id, newAnswers.filter(a => a.trim()));
                    }}
                    rows={4}
                    className={`focus-brand flex-1 ${hasError ? 'border-rose-500' : ''}`}
                  />
                  {index === answers.length - 1 && (
                    <Button type="button" variant="brand" onClick={() => { setMultipleAnswers(prev => ({ ...prev, [field.id]: [...answers, ''] })); }}>
                      +
                    </Button>
                  )}
                  {answers.length > 1 && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        const newAnswers = answers.filter((_, i) => i !== index);
                        setMultipleAnswers(prev => ({ ...prev, [field.id]: newAnswers }));
                        handleFieldChange(field.id, newAnswers.filter(a => a.trim()));
                      }}
                      className="hover:bg-rose-50 hover:text-rose-700"
                    >
                      ×
                    </Button>
                  )}
                </div>
              ))}
              {hasError && <p className="text-sm text-rose-500">{hasError}</p>}
            </div>
          );
        }
        return (
          <div key={field.id} className="space-y-2">
            <Label htmlFor={field.id}>
              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              {field.required && <span className="text-rose-500 ml-1">*</span>}
            </Label>
            <Textarea
              id={field.id}
              value={formData[field.id] || ''}
              onChange={(e) => handleFieldChange(field.id, e.target.value)}
              rows={4}
              className={`focus-brand ${hasError ? 'border-rose-500' : ''}`}
            />
            {field.allow_attachments && (
              <div className="space-y-2">
                <div
                  className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center bg-gray-50 hover:bg-gray-100 transition-colors cursor-pointer"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.currentTarget.classList.add('border-brand', 'bg-blue-50');
                  }}
                  onDragLeave={(e) => {
                    e.currentTarget.classList.remove('border-brand', 'bg-blue-50');
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.currentTarget.classList.remove('border-brand', 'bg-blue-50');
                    const files = Array.from(e.dataTransfer.files);
                    if (files.length > 0) {
                      setUploadedFiles(prev => ({
                        ...prev,
                        [field.id]: [...(prev[field.id] || []), ...files]
                      }));
                    }
                  }}
                  onClick={() => {
                    const input = document.getElementById(`file-${field.id}`) as HTMLInputElement;
                    input?.click();
                  }}
                >
                  <div className="flex items-center justify-center gap-2">
                    <Upload className="w-4 h-4 text-gray-500" />
                    <p className="text-sm text-gray-500">Drag files here or click to upload</p>
                  </div>
                  <Input
                    id={`file-${field.id}`}
                    type="file"
                    multiple
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []);
                      if (files.length > 0) {
                        setUploadedFiles(prev => ({
                          ...prev,
                          [field.id]: [...(prev[field.id] || []), ...files]
                        }));
                      }
                    }}
                    className="hidden"
                  />
                </div>
                {uploadedFiles[field.id] && uploadedFiles[field.id].length > 0 && (
                  <div className="space-y-1">
                    {uploadedFiles[field.id].map((file, index) => (
                      <div key={index} className="flex items-center justify-between text-sm bg-gray-50 p-2 rounded">
                        <span className="text-gray-700">{file.name}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setUploadedFiles(prev => ({
                              ...prev,
                              [field.id]: prev[field.id].filter((_, i) => i !== index)
                            }));
                          }}
                          className="h-6 w-6 p-0 hover:bg-rose-50 hover:text-rose-700"
                        >
                          ×
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {hasError && <p className="text-sm text-rose-500">{hasError}</p>}
          </div>
        );

      case 'date':
        return (
          <div key={field.id} className="space-y-2">
            <Label htmlFor={field.id}>
              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              {field.required && <span className="text-rose-500 ml-1">*</span>}
            </Label>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={`focus-brand w-full justify-start text-left font-normal ${hasError ? 'border-rose-500' : ''}`}
                  style={{
                    borderColor: hasError ? '#ef4444' : 'var(--hairline)',
                    backgroundColor: 'var(--surface)',
                    color: formData[field.id] ? 'var(--ink)' : 'var(--ink-faint)'
                  }}
                >
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {formData[field.id] ? formatDate(formData[field.id]) : "Select date"}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={parseDateFromInput(formData[field.id])}
                  onSelect={(date) => handleFieldChange(field.id, formatDateForInput(date))}
                  initialFocus
                  classNames={{
                    day_selected: "text-white hover:text-white focus:text-white",
                  }}
                  modifiersStyles={{
                    selected: { backgroundColor: "rgb(var(--c-brand))" }
                  }}
                />
              </PopoverContent>
            </Popover>
            {hasError && <p className="text-sm text-rose-500">{hasError}</p>}
          </div>
        );

      case 'select':
        const selectedValue = otherFieldSelected[field.id] ? '__OTHER__' : (formData[field.id] || '');
        const showYesReason = field.require_yes_reason && selectedValue.toLowerCase() === 'yes';
        const showNoReason = field.require_no_reason && selectedValue.toLowerCase() === 'no';

        return (
          <div key={field.id} className="space-y-2">
            <Label htmlFor={field.id}>
              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              {field.required && <span className="text-rose-500 ml-1">*</span>}
            </Label>
            <Select
              value={selectedValue}
              onValueChange={(value) => {
                if (value === '__OTHER__') {
                  // Mark that Other is selected
                  setOtherFieldSelected(prev => ({ ...prev, [field.id]: true }));
                  handleFieldChange(field.id, otherFieldValues[field.id] || '');
                } else {
                  // Regular option selected
                  setOtherFieldSelected(prev => ({ ...prev, [field.id]: false }));
                  handleFieldChange(field.id, value);
                  // Clear the other field value
                  setOtherFieldValues(prev => {
                    const newValues = { ...prev };
                    delete newValues[field.id];
                    return newValues;
                  });

                  // Clear reason if switching away from Yes/No
                  if (value.toLowerCase() !== 'yes' && value.toLowerCase() !== 'no') {
                    setYesNoReasons(prev => {
                      const newReasons = { ...prev };
                      delete newReasons[field.id];
                      return newReasons;
                    });
                  }
                }
              }}
            >
              <SelectTrigger className={`focus-brand ${hasError ? 'border-rose-500' : ''}`}>
                <SelectValue placeholder="Select an option" />
              </SelectTrigger>
              <SelectContent>
                {field.options?.map((option: string) => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
                {field.include_other && (
                  <SelectItem value="__OTHER__">Other</SelectItem>
                )}
              </SelectContent>
            </Select>
            {otherFieldSelected[field.id] && (
              <Input
                placeholder="Please specify..."
                value={otherFieldValues[field.id] || ''}
                onChange={(e) => {
                  const value = e.target.value;
                  setOtherFieldValues(prev => ({ ...prev, [field.id]: value }));
                  // Store the actual value in formData
                  handleFieldChange(field.id, value);
                }}
                className="focus-brand mt-2"
              />
            )}
            {showYesReason && (
              <div className="mt-2">
                <Textarea
                  id={`${field.id}-yes-reason`}
                  value={yesNoReasons[field.id] || ''}
                  onChange={(e) => {
                    setYesNoReasons(prev => ({ ...prev, [field.id]: e.target.value }));
                  }}
                  className="focus-brand"
                  rows={3}
                />
              </div>
            )}
            {showNoReason && (
              <div className="mt-2">
                <Textarea
                  id={`${field.id}-no-reason`}
                  value={yesNoReasons[field.id] || ''}
                  onChange={(e) => {
                    setYesNoReasons(prev => ({ ...prev, [field.id]: e.target.value }));
                  }}
                  className="focus-brand"
                  rows={3}
                />
              </div>
            )}
            {hasError && <p className="text-sm text-rose-500">{hasError}</p>}
          </div>
        );

      case 'radio':
        return (
          <div key={field.id} className="space-y-2">
            <Label>
              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              {field.required && <span className="text-rose-500 ml-1">*</span>}
            </Label>
            <RadioGroup value={formData[field.id] || ''} onValueChange={(value) => handleFieldChange(field.id, value)}>
              <div className="space-y-2">
                {field.options?.map((option: string) => (
                  <div key={option} className="flex items-center space-x-2">
                    <RadioGroupItem value={option} id={`${field.id}-${option}`} />
                    <Label htmlFor={`${field.id}-${option}`} className="font-normal cursor-pointer">
                      {option}
                    </Label>
                  </div>
                ))}
              </div>
            </RadioGroup>
            {hasError && <p className="text-sm text-rose-500">{hasError}</p>}
          </div>
        );

      case 'checkbox':
        return (
          <div key={field.id} className="space-y-2">
            <Label>
              <span dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              {field.required && <span className="text-rose-500 ml-1">*</span>}
            </Label>
            <div className="space-y-2">
              {field.options?.map((option: string) => (
                <div key={option} className="flex items-center space-x-2">
                  <Checkbox
                    id={`${field.id}-${option}`}
                    checked={formData[field.id]?.includes(option) || false}
                    onCheckedChange={(checked) => handleCheckboxChange(field.id, option, checked as boolean)}
                  />
                  <Label htmlFor={`${field.id}-${option}`} className="font-normal cursor-pointer">
                    {option}
                  </Label>
                </div>
              ))}
              {field.include_other && (
                <>
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id={`${field.id}-__OTHER__`}
                      checked={formData[field.id]?.includes('__OTHER__') || false}
                      onCheckedChange={(checked) => {
                        handleCheckboxChange(field.id, '__OTHER__', checked as boolean);
                        if (!checked) {
                          // Clear the other field value when unchecked
                          setOtherFieldValues(prev => ({ ...prev, [field.id]: '' }));
                        }
                      }}
                    />
                    <Label htmlFor={`${field.id}-__OTHER__`} className="font-normal cursor-pointer">
                      Other
                    </Label>
                  </div>
                  {formData[field.id]?.includes('__OTHER__') && (
                    <Input
                      placeholder="Please specify..."
                      value={otherFieldValues[field.id] || ''}
                      onChange={(e) => setOtherFieldValues(prev => ({ ...prev, [field.id]: e.target.value }))}
                      className="ml-6"
                    />
                  )}
                </>
              )}
            </div>
            {hasError && <p className="text-sm text-rose-500">{hasError}</p>}
          </div>
        );

      case 'section':
        return (
          <div key={field.id} className="py-4">
            <div className="font-bold text-gray-900 border-b-2 border-gray-300 pb-2" style={{ whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: field.label }} />
          </div>
        );

      case 'description':
        return (
          <div key={field.id} className="py-2">
            <div className="text-gray-600" style={{ whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: field.label }} />
          </div>
        );

      case 'link':
        try {
          const linkUrl = (Array.isArray(field.options) && field.options.length > 0) ? field.options[0] : '';
          const linkTitle = field.label ? String(field.label).replace(/<[^>]*>/g, '').trim() || 'Embedded content' : 'Embedded content';

          if (!linkUrl) {
            return null;
          }

          return (
            <div key={field.id} className="space-y-2">
              {field.label && typeof field.label === 'string' && (
                <div className="font-medium text-gray-900" dangerouslySetInnerHTML={{ __html: field.label }} style={{ whiteSpace: 'pre-wrap' }} />
              )}
              <div className="w-full border rounded-lg overflow-hidden bg-gray-50">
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

      default:
        return null;
    }
  };

  // Loading state
  if (loading) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="text-center">
          <Loader className="h-12 w-12 animate-spin text-brand mx-auto mb-4" />
          <p className="text-gray-600 text-lg font-medium">Loading form...</p>
        </div>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center px-6">
        <div className="text-center max-w-md">
          <div className="flex justify-center mb-6">
            <Image src="/images/logo.png" alt="Logo" width={60} height={60} className="rounded-xl" />
          </div>
          <div className="rounded-full bg-rose-50 p-4 w-20 h-20 mx-auto mb-6 flex items-center justify-center">
            <FileText className="h-10 w-10 text-rose-500" />
          </div>
          <h2 className="text-3xl font-bold text-gray-900 mb-4">Form Not Available</h2>
          <p className="text-lg text-gray-600 leading-relaxed">{error}</p>
        </div>
      </div>
    );
  }

  // Didn't pass a qualifying question.
  if (gateFailed && !submitted) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center px-6">
        <div className="text-center max-w-md">
          <div className="flex justify-center mb-6">
            <Image src="/images/logo.png" alt="Logo" width={60} height={60} className="rounded-xl" />
          </div>
          <h2 className="text-3xl font-bold text-gray-900 mb-4">Not eligible yet</h2>
          <p className="text-lg text-gray-600 leading-relaxed whitespace-pre-line">
            {form?.gate_fail_message?.trim() || DEFAULT_GATE_FAIL_MESSAGE}
          </p>
          <Button variant="outline" className="mt-8" onClick={() => setGateFailed(false)}>
            Go back and change my answers
          </Button>
        </div>
      </div>
    );
  }

  // Success state - only show full-page success if thank you page is NOT enabled
  if (submitted && !form?.enable_thank_you_page) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center px-6">
        <div className="text-center max-w-md">
          <div className="flex justify-center mb-6">
            <Image src="/images/logo.png" alt="Logo" width={60} height={60} className="rounded-xl" />
          </div>
          <div className="rounded-full bg-emerald-50 p-4 w-20 h-20 mx-auto mb-6 flex items-center justify-center">
            <CheckCircle2 className="h-10 w-10 text-emerald-600" />
          </div>
          <h2 className="text-3xl font-bold text-gray-900 mb-4">Thank you!</h2>
          {/* [2026-08-19, Andy] Author-supplied close-out, falling back to the
              default when blank. whitespace-pre-line so a message written as
              two short paragraphs arrives as two paragraphs — these get used
              for "what happens next" instructions, which read badly as one
              run-on block. */}
          <p className="text-lg text-gray-600 leading-relaxed whitespace-pre-line">
            {form?.thank_you_message?.trim() || 'Your response has been submitted successfully.'}
          </p>
          <p className="mt-6 text-sm text-gray-500">You can now close this tab.</p>
        </div>
      </div>
    );
  }

  // Form state
  return (
    <div className="min-h-screen bg-white">
      <div className="max-w-2xl mx-auto px-6 py-16">
        {/* Logo and Title */}
        <div className="text-center mb-12">
          <div className="flex justify-center mb-6">
            <Image src="/images/logo.png" alt="Logo" width={60} height={60} className="rounded-xl" />
          </div>
          <h1 className="text-4xl font-bold text-gray-900 mb-4">{form?.name}</h1>
          {form?.description && (
            <p className="text-lg text-gray-600 leading-relaxed max-w-xl mx-auto">{form.description}</p>
          )}
        </div>

        {/* Form Content */}
        <div className="max-w-xl mx-auto">
          <form onSubmit={handleSubmit} className="space-y-8">
              {/* Page indicator */}
              {totalPages > 1 && (
                <div className="flex justify-center mb-8">
                  <div className="flex gap-2">
                    {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
                      <div
                        key={pageNum}
                        className={`h-2 rounded-full transition-all duration-300 ${
                          pageNum === currentPage
                            ? 'bg-brand w-8'
                            : pageNum < currentPage
                            ? 'bg-brand opacity-30 w-2'
                            : 'bg-gray-300 w-2'
                        }`}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Draft-restored notice — the client returned to a form they
                  had started on this device; their answers came back from
                  the local draft. Files can't be drafted, so they're asked
                  to re-attach. "Start fresh" wipes the draft + resets. */}
              {draftRestored && !submitted && (
                <div className="rounded-lg border border-brand/30 bg-brand/5 px-4 py-3 flex items-start gap-3">
                  <CheckCircle2 className="h-5 w-5 text-brand flex-shrink-0 mt-0.5" />
                  <p className="flex-1 text-sm text-gray-700 leading-relaxed">
                    Welcome back — we restored the answers you started earlier on this device. Any file attachments will need to be re-added.
                  </p>
                  <button
                    type="button"
                    onClick={discardDraft}
                    className="text-xs text-gray-500 underline hover:text-gray-800 shrink-0 mt-0.5"
                  >
                    Start fresh
                  </button>
                </div>
              )}

              {/* Submit-blocked banner — shown when a submit attempt fails
                  validation. Jumps the user to the offending page and tells
                  them what's wrong (replaces the old silent no-op). */}
              {submitBlockedMsg && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 text-rose-500 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-rose-700 leading-relaxed">{submitBlockedMsg}</p>
                </div>
              )}

              {/* Form fields for current page */}
              {form?.fields
                .filter(field => field.page_number === currentPage)
                .map(field => renderField(field))}

              {/* Navigation buttons - hide when on thank you page after submission */}
              {!(form?.enable_thank_you_page && currentPage === totalPages && submitted) && (
                <div className="pt-8 flex gap-4 justify-center items-center">
                  {currentPage > 1 && !submitted && (
                    <Button
                      type="button"
                      onClick={handlePreviousPage}
                      className="px-6 h-12 text-base font-medium rounded-lg bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 transition-all flex items-center gap-2"
                    >
                      <ChevronLeft className="h-5 w-5" />
                      Previous
                    </Button>
                  )}
                  {/* Show Next button or Submit button based on current page and thank you page setting */}
                  {(form?.enable_thank_you_page && currentPage < totalPages - 1) || (!form?.enable_thank_you_page && currentPage < totalPages) ? (
                    <Button
                      type="button"
                      onClick={handleNextPage}
                      className="px-6 h-12 text-base font-medium rounded-lg bg-brand hover:bg-[#2d6570] text-white transition-all flex items-center gap-2"
                    >
                      Next
                      <ChevronRight className="h-5 w-5" />
                    </Button>
                  ) : !submitted && (
                    <Button
                      type="submit"
                      disabled={submitting}
                      className="px-6 h-12 text-base font-medium rounded-lg bg-brand hover:bg-[#2d6570] text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                    >
                      {submitting ? (
                        <>
                          <Loader className="h-5 w-5 animate-spin" />
                          Submitting...
                        </>
                      ) : (
                        <>
                          Submit
                          <ChevronRight className="h-5 w-5" />
                        </>
                      )}
                    </Button>
                  )}
                </div>
              )}

            </form>
          </div>
        </div>
      </div>
  );
}

