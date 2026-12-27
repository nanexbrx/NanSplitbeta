import React, { useEffect, useState, useRef } from 'react';
import { avatarColor } from '../utils/avatarColor';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Crown,
  MoreHorizontal,
  Plus,
  Star,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { BillSession, Member, SavedCircle, SavedPerson } from '../types';
import { StorageService } from '../services/storage';
import { PerfProfiler } from '../utils/perfInstrumentation';
import { useSafeAutoFocus } from '../utils/safeAutoFocus';
import { MAX_MEMBERS_PER_SESSION } from '../utils/billLimits';
import { Sheet } from './Sheet';
import { StepBar } from './StepBar';
import { SearchList } from './SearchList';
import { matchesSearch } from '../utils/search';

interface MembersStepProps {
  session: BillSession;
  onUpdateMembers: (members: Member[]) => void;
  onUpdatePayer?: (payerMemberId: string | undefined) => void;
  onContinue: () => void;
  onBack: () => void;
}

const MEMBER_COLORS = [
  '#2563EB', // Blue
  '#059669', // Emerald
  '#D97706', // Amber
  '#7C3AED', // Violet
  '#DB2777', // Pink
  '#0891B2', // Cyan
  '#EA580C', // Orange
  '#4F46E5', // Indigo
  '#65A30D', // Lime
];

export const MembersStep: React.FC<MembersStepProps> = ({
  session,
  onUpdateMembers,
  onUpdatePayer,
  onContinue,
  onBack,
}) => {
  PerfProfiler.recordRender('MembersStep');
  const [members, setMembers] = useState<Member[]>(session.members || []);
  const [payerMemberId, setPayerMemberId] = useState<string | undefined>(
    session.payerMemberId || session.members?.[0]?.id
  );
  // Follow changes that arrive from another device while this screen is open
  useEffect(() => {
    setMembers(session.members || []);
  }, [session.members]);
  useEffect(() => {
    if (session.payerMemberId) setPayerMemberId(session.payerMemberId);
  }, [session.payerMemberId]);
  const isFull = members.length >= MAX_MEMBERS_PER_SESSION;
  const [newMemberName, setNewMemberName] = useState('');
  const [memberToDelete, setMemberToDelete] = useState<Member | null>(null);

  // Saved Persons & Circles state (lazy initializers avoid reading localStorage on every render)
  const [savedPersons, setSavedPersons] = useState<SavedPerson[]>(() => StorageService.getSavedPersons());
  const [savedCircles, setSavedCircles] = useState<SavedCircle[]>(() => StorageService.getSavedCircles());

  // Modals / forms
  const [showSaveCircleModal, setShowSaveCircleModal] = useState(false);
  const [circleNameInput, setCircleNameInput] = useState('');
  const [showSavePersonModal, setShowSavePersonModal] = useState(false);
  const [personNameInput, setPersonNameInput] = useState('');
  const [personPhoneInput, setPersonPhoneInput] = useState('');
  const [personBankInput, setPersonBankInput] = useState('');

  const memberInputRef = useRef<HTMLInputElement>(null);
  const circleInputRef = useRef<HTMLInputElement>(null);
  const personInputRef = useRef<HTMLInputElement>(null);
  useSafeAutoFocus(memberInputRef, true);
  useSafeAutoFocus(circleInputRef, showSaveCircleModal);
  useSafeAutoFocus(personInputRef, showSavePersonModal);

  const handleTogglePayer = (memberId: string) => {
    const nextPayer = payerMemberId === memberId ? undefined : memberId;
    setPayerMemberId(nextPayer);
    onUpdatePayer?.(nextPayer);
  };

  const handleAddMember = (nameToAdd?: string, preferredColor?: string) => {
    const rawName = nameToAdd || newMemberName;
    const name = rawName.trim();
    if (!name || isFull) return;

    // Pick next color
    const colorIndex = members.length % MEMBER_COLORS.length;
    const color = preferredColor || MEMBER_COLORS[colorIndex];

    const newMember: Member = {
      id: `mem_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name,
      color,
    };

    const updated = [...members, newMember];
    setMembers(updated);
    onUpdateMembers(updated);
    StorageService.addRecentMember(name);
    setNewMemberName('');

    // If this is the first member added and no payer set yet, set as default payer
    if (members.length === 0 && !payerMemberId) {
      setPayerMemberId(newMember.id);
      onUpdatePayer?.(newMember.id);
    }
  };

  // Check if member has allocated items in any receipt
  const checkMemberHasAllocations = (memberId: string): number => {
    let count = 0;
    for (const receipt of session.receipts || []) {
      for (const item of receipt.items || []) {
        if (item.allocations?.some((a) => a.memberId === memberId && a.portions > 0)) {
          count++;
        }
      }
    }
    return count;
  };

  const requestDeleteMember = (member: Member) => {
    const allocatedCount = checkMemberHasAllocations(member.id);
    if (allocatedCount > 0) {
      setMemberToDelete(member);
    } else {
      executeDeleteMember(member.id);
    }
  };

  const executeDeleteMember = (memberId: string) => {
    const updated = members.filter((m) => m.id !== memberId);
    setMembers(updated);
    onUpdateMembers(updated);
    if (payerMemberId === memberId) {
      const nextPayer = updated[0]?.id;
      setPayerMemberId(nextPayer);
      onUpdatePayer?.(nextPayer);
    }
    setMemberToDelete(null);
  };

  const handleMove = (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= members.length) return;
    const copy = [...members];
    const temp = copy[index];
    copy[index] = copy[targetIndex];
    copy[targetIndex] = temp;
    setMembers(copy);
    onUpdateMembers(copy);
  };

  const handleUpdateName = (id: string, name: string) => {
    const updated = members.map((m) => (m.id === id ? { ...m, name } : m));
    setMembers(updated);
    onUpdateMembers(updated);
  };

  // Circle actions
  const handleSaveCurrentAsCircle = () => {
    if (!circleNameInput.trim() || members.length === 0) return;

    const newCircle: SavedCircle = {
      id: `circle_${Date.now()}`,
      name: circleNameInput.trim(),
      color: members[0]?.color || '#4F46E5',
      members: members.map((m) => ({
        name: m.name,
        color: m.color,
      })),
      createdAt: Date.now(),
    };

    StorageService.saveCircle(newCircle);
    setSavedCircles(StorageService.getSavedCircles());
    setCircleNameInput('');
    setShowSaveCircleModal(false);
  };

  const handleApplyCircle = (circle: SavedCircle) => {
    // Yang sudah ikut tetap, supaya pesanannya tidak hilang
    const incoming = circle.members.filter(
      (cm) => !members.some((m) => m.name.toLowerCase() === cm.name.toLowerCase())
    );
    if (incoming.length + members.length > MAX_MEMBERS_PER_SESSION) return;
    const updated: Member[] = [
      ...members,
      ...incoming.map((cm, idx) => ({
        id: `mem_${Date.now()}_${idx}`,
        name: cm.name,
        color: cm.color || MEMBER_COLORS[(members.length + idx) % MEMBER_COLORS.length],
      })),
    ];
    setMembers(updated);
    onUpdateMembers(updated);
    if (!payerMemberId && updated[0]) {
      setPayerMemberId(updated[0].id);
      onUpdatePayer?.(updated[0].id);
    }
  };

  const handleDeleteCircle = (circleId: string) => {
    StorageService.deleteCircle(circleId);
    setSavedCircles(StorageService.getSavedCircles());
  };

  // Person actions
  const handleSaveMemberAsPerson = (member: Member) => {
    const person: SavedPerson = {
      id: `person_${Date.now()}`,
      name: member.name,
      color: member.color,
      createdAt: Date.now(),
    };
    StorageService.savePerson(person);
    setSavedPersons(StorageService.getSavedPersons());
  };

  const handleCreateNewPerson = () => {
    if (!personNameInput.trim()) return;

    const person: SavedPerson = {
      id: `person_${Date.now()}`,
      name: personNameInput.trim(),
      phoneNumber: personPhoneInput.trim() || undefined,
      bankAccount: personBankInput.trim() || undefined,
      color: MEMBER_COLORS[savedPersons.length % MEMBER_COLORS.length],
      createdAt: Date.now(),
    };

    StorageService.savePerson(person);
    setSavedPersons(StorageService.getSavedPersons());
    setPersonNameInput('');
    setPersonPhoneInput('');
    setPersonBankInput('');
    setShowSavePersonModal(false);
  };

  const handleDeletePerson = (personId: string) => {
    StorageService.deletePerson(personId);
    setSavedPersons(StorageService.getSavedPersons());
  };

  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [editName, setEditName] = useState('');
  const [picker, setPicker] = useState<'payer' | 'circles' | 'contacts' | null>(null);

  const payer = members.find((m) => m.id === payerMemberId) || null;
  const isIn = (name: string) => members.some((m) => m.name.toLowerCase() === name.toLowerCase());
  const suggestions = savedPersons.filter((p) => !isIn(p.name) && matchesSearch(p.name, newMemberName));
  const editingIndex = members.findIndex((m) => m.id === editingMember?.id);

  const avatar = (name: string, color: string | undefined, size = 'w-9 h-9 text-sm') => (
    <span
      className={`${size} rounded-full flex items-center justify-center text-white font-semibold shrink-0`}
      style={{ backgroundColor: avatarColor(color) }}
      aria-hidden="true"
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
  const pillClass =
    'px-4 rounded-full bg-raised hover:bg-raised-2 text-ink-soft text-sm font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer';
  const sheetRowClass = 'w-full min-h-14 px-4 text-left flex items-center gap-3 text-base text-ink cursor-pointer';

  return (
    <div className="max-w-xl mx-auto px-4 pt-3 pb-28 space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">Siapa yang ikut?</h1>

      <div className="space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleAddMember();
          }}
          className="flex gap-2"
        >
          <input
            ref={memberInputRef}
            id="add-member-input"
            type="text"
            aria-label="Nama teman"
            value={newMemberName}
            onChange={(e) => setNewMemberName(e.target.value)}
            enterKeyHint="done"
            placeholder="Nama teman"
            className="min-w-0 flex-1 h-13 px-5 bg-surface border border-line rounded-full text-base text-ink placeholder:text-muted focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
          />
          <button
            id="add-member-btn"
            type="submit"
            aria-label="Tambah"
            disabled={!newMemberName.trim() || isFull}
            className="w-13 h-13 shrink-0 rounded-full bg-brand hover:bg-card disabled:bg-raised-2 disabled:text-muted text-white flex items-center justify-center"
          >
            <Plus className="w-6 h-6" />
          </button>
        </form>

        <div className="snap-row !gap-2">
          <button type="button" onClick={() => setPicker('circles')} className={`${pillClass} snap-start shrink-0`}>
            <Users className="w-4 h-4" />
            Circle
          </button>
          <button type="button" onClick={() => setPicker('contacts')} className={`${pillClass} snap-start shrink-0`}>
            <Star className="w-4 h-4" />
            Kontak
          </button>
          {suggestions.map((person) => (
            <button
              type="button"
              key={person.id}
              disabled={isFull}
              onClick={() => handleAddMember(person.name, person.color)}
              className="snap-start shrink-0 px-4 rounded-full bg-brand-soft text-brand-ink text-sm font-medium whitespace-nowrap flex items-center gap-1 disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              {person.name}
            </button>
          ))}
        </div>

        {isFull && (
          <p className="text-sm text-warn bg-warn-soft rounded-2xl px-4 py-3">
            Maksimal {MAX_MEMBERS_PER_SESSION} orang per tagihan.
            {members.length > MAX_MEMBERS_PER_SESSION &&
              ` Orang ke-${MAX_MEMBERS_PER_SESSION + 1} dan seterusnya hanya tersimpan di perangkat ini.`}
          </p>
        )}
      </div>

      {members.length === 0 ? (
        <div className="py-12 text-center text-base text-muted">Belum ada nama.</div>
      ) : (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-ink">{members.length} orang</h2>
            {members.length > 1 && (
              <button
                type="button"
                onClick={() => setShowSaveCircleModal(true)}
                className="px-3 -mr-3 rounded-full text-sm font-semibold text-brand-ink hover:bg-brand-soft"
              >
                Simpan circle
              </button>
            )}
          </div>
          <SearchList<Member> items={members} idOf={(m) => m.id} textOf={(m) => m.name}>
          {(shown) => (
          <div className="bg-surface border border-line rounded-3xl divide-y divide-line overflow-hidden">
            {shown.map((member) => {
              const itemCount = checkMemberHasAllocations(member.id);
              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => {
                    setEditingMember(member);
                    setEditName(member.name);
                  }}
                  className="rise-in w-full h-14 px-4 text-left flex items-center gap-3 cursor-pointer"
                >
                  {avatar(member.name, member.color, 'w-8 h-8 text-sm')}
                  <span className="flex-1 min-w-0 text-base font-medium text-ink truncate">{member.name}</span>
                  <span className="text-sm text-muted whitespace-nowrap">
                    {member.id === payerMemberId ? (
                      <span className="text-warn font-medium">Nalangin</span>
                    ) : itemCount > 0 ? (
                      `${itemCount} menu`
                    ) : null}
                  </span>
                  <MoreHorizontal className="w-5 h-5 text-muted shrink-0" aria-hidden="true" />
                </button>
              );
            })}
          </div>
          )}
          </SearchList>

          <button
            type="button"
            onClick={() => setPicker('payer')}
            className="w-full h-14 px-4 bg-warn-soft rounded-3xl text-left flex items-center gap-3 cursor-pointer"
          >
            <Crown className="w-5 h-5 text-warn shrink-0" aria-hidden="true" />
            <span className="text-base text-ink">Yang menalangi</span>
            <span className="ml-auto min-w-0 truncate text-base font-semibold text-ink">{payer?.name || 'Pilih'}</span>
            <ChevronRight className="w-5 h-5 text-muted shrink-0" aria-hidden="true" />
          </button>
        </section>
      )}

      <StepBar
        onBack={onBack}
        nextLabel="Lanjut"
        nextId="members-continue-btn"
        onNext={onContinue}
        disabled={members.length === 0}
      />

      {picker === 'payer' && (
        <Sheet label="Yang menalangi" width="max-w-sm" onClose={() => setPicker(null)}>
          <h2 className="text-xl font-semibold text-ink">Siapa yang menalangi?</h2>
          <SearchList<Member> items={members} idOf={(m) => m.id} textOf={(m) => m.name}>
          {(shown) => (
          <div className="-mx-2">
            {shown.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={m.id === payerMemberId}
                onClick={() => {
                  if (m.id !== payerMemberId) handleTogglePayer(m.id);
                  setPicker(null);
                }}
                className={`${sheetRowClass} rounded-2xl ${m.id === payerMemberId ? 'bg-brand-soft' : ''}`}
              >
                {avatar(m.name, m.color)}
                <span className="flex-1 min-w-0 truncate">{m.name}</span>
                {m.id === payerMemberId && <Check className="w-5 h-5 text-brand-ink" />}
              </button>
            ))}
          </div>
          )}
          </SearchList>
        </Sheet>
      )}

      {editingMember && editingIndex >= 0 && (
        <Sheet label={`Atur ${editingMember.name}`} width="max-w-sm" onClose={() => setEditingMember(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = editName.trim();
              if (name && name !== editingMember.name) handleUpdateName(editingMember.id, name);
              setEditingMember(null);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              aria-label="Nama"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="min-w-0 flex-1 h-13 px-5 bg-surface border border-line rounded-full text-base text-ink focus:outline-hidden focus:ring-2 focus:ring-brand"
            />
            <button
              type="submit"
              disabled={!editName.trim()}
              className="h-13 px-5 rounded-full bg-brand hover:bg-card disabled:opacity-50 text-white text-base font-semibold"
            >
              Simpan
            </button>
          </form>
          <div className="rounded-3xl bg-base divide-y divide-line overflow-hidden">
            {editingMember.id !== payerMemberId && (
              <button
                type="button"
                onClick={() => {
                  handleTogglePayer(editingMember.id);
                  setEditingMember(null);
                }}
                className={sheetRowClass}
              >
                <Crown className="w-5 h-5 text-warn" />
                Jadikan penalang
              </button>
            )}
            {!savedPersons.some((p) => p.name.toLowerCase() === editingMember.name.toLowerCase()) && (
              <button
                type="button"
                onClick={() => {
                  handleSaveMemberAsPerson(editingMember);
                  setEditingMember(null);
                }}
                className={sheetRowClass}
              >
                <Star className="w-5 h-5 text-muted" />
                Simpan ke kontak
              </button>
            )}
            {editingIndex > 0 && (
              <button type="button" onClick={() => handleMove(editingIndex, 'up')} className={sheetRowClass}>
                <ArrowUp className="w-5 h-5 text-muted" />
                Geser ke atas
              </button>
            )}
            {editingIndex < members.length - 1 && (
              <button type="button" onClick={() => handleMove(editingIndex, 'down')} className={sheetRowClass}>
                <ArrowDown className="w-5 h-5 text-muted" />
                Geser ke bawah
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                requestDeleteMember(editingMember);
                setEditingMember(null);
              }}
              className={`${sheetRowClass} !text-danger`}
            >
              <Trash2 className="w-5 h-5" />
              Hapus dari tagihan
            </button>
          </div>
        </Sheet>
      )}

      {picker === 'circles' && (
        <Sheet label="Circle" width="max-w-md" onClose={() => setPicker(null)}>
          <div>
            <h2 className="text-xl font-semibold text-ink">Circle</h2>
            <p className="text-sm text-muted">Grup yang sering patungan bareng.</p>
          </div>
          {savedCircles.length === 0 ? (
            <p className="py-6 text-center text-base text-muted">Belum ada circle tersimpan.</p>
          ) : (
            <SearchList<(typeof savedCircles)[number]> items={savedCircles} idOf={(c) => c.id} textOf={(c) => [c.name, ...c.members.map((m) => m.name)].join(' ')} label="Cari circle atau nama">
            {(shown) => (
            <div className="rounded-3xl bg-base divide-y divide-line overflow-hidden">
              {shown.map((circle) => {
                const tooMany = circle.members.filter((m) => !isIn(m.name)).length + members.length > MAX_MEMBERS_PER_SESSION;
                return (
                  <div key={circle.id} className="flex items-center">
                    <button
                      type="button"
                      disabled={tooMany}
                      onClick={() => {
                        handleApplyCircle(circle);
                        setPicker(null);
                      }}
                      className="flex-1 min-w-0 min-h-18 px-4 py-3 text-left cursor-pointer disabled:opacity-50"
                    >
                      <span className="block text-base font-medium text-ink truncate">{circle.name}</span>
                      <span className="block text-sm text-muted truncate">
                        {tooMany
                          ? `Lebih dari ${MAX_MEMBERS_PER_SESSION} orang`
                          : circle.members.map((m) => m.name).join(', ')}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCircle(circle.id)}
                      aria-label={`Hapus circle ${circle.name}`}
                      className="w-11 h-11 mr-1 rounded-full text-muted hover:text-danger flex items-center justify-center"
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                  </div>
                );
              })}
            </div>
            )}
            </SearchList>
          )}
        </Sheet>
      )}

      {picker === 'contacts' && (
        <Sheet label="Kontak" width="max-w-md" onClose={() => setPicker(null)}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xl font-semibold text-ink">Kontak</h2>
            <button type="button" onClick={() => setShowSavePersonModal(true)} className={pillClass}>
              <UserPlus className="w-4 h-4" />
              Tambah
            </button>
          </div>
          {savedPersons.length === 0 ? (
            <p className="py-6 text-center text-base text-muted">Belum ada kontak tersimpan.</p>
          ) : (
            <SearchList<SavedPerson> items={savedPersons} idOf={(p) => p.id} textOf={(p) => `${p.name} ${p.phoneNumber ?? ''} ${(p.phoneNumber ?? '').replace(/\D/g, '')}`} label="Cari kontak">
            {(shown) => (
            <div className="rounded-3xl bg-base divide-y divide-line overflow-hidden">
              {shown.map((person) => {
                const added = isIn(person.name);
                return (
                  <div key={person.id} className="flex items-center">
                    <button
                      type="button"
                      disabled={added || isFull}
                      onClick={() => handleAddMember(person.name, person.color)}
                      className="flex-1 min-w-0 min-h-16 px-4 py-2.5 text-left flex items-center gap-3 cursor-pointer"
                    >
                      {avatar(person.name, person.color)}
                      <span className="flex-1 min-w-0">
                        <span className="block text-base font-medium text-ink truncate">{person.name}</span>
                        {person.phoneNumber && <span className="block text-sm text-muted truncate">{person.phoneNumber}</span>}
                      </span>
                      {added ? <Check className="w-5 h-5 text-success" aria-label="Sudah ikut" /> : <Plus className="w-5 h-5 text-brand-ink" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeletePerson(person.id)}
                      aria-label={`Hapus kontak ${person.name}`}
                      className="w-11 h-11 mr-1 rounded-full text-muted hover:text-danger flex items-center justify-center"
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                  </div>
                );
              })}
            </div>
            )}
            </SearchList>
          )}
        </Sheet>
      )}

      {/* Modal: Simpan Circle Baru */}
      {showSaveCircleModal && (
        <Sheet label="Simpan circle" width="max-w-sm" className="px-5 pb-5 sm:p-6 space-y-4 overflow-y-auto" onClose={() => setShowSaveCircleModal(false)}>
            <div>
              <h3 className="text-xl font-semibold text-ink">Simpan Sebagai Circle</h3>
              <p className="text-sm text-muted mt-0.5">
                Simpan {members.length} anggota saat ini sebagai satu grup circle permanen.
              </p>
            </div>

            <div>
              <label className="block text-sm text-ink-soft mb-1.5">Nama Circle</label>
              <input
                ref={circleInputRef}
                type="text"
                value={circleNameInput}
                onChange={(e) => setCircleNameInput(e.target.value)}
                placeholder="Teman kantor"
                className="w-full min-h-12 px-4 text-base border border-line rounded-2xl focus:ring-2 focus:ring-brand outline-hidden"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSaveCircleModal(false)}
                className="flex-1 min-h-13 px-4 rounded-full bg-raised hover:bg-raised-2 text-ink text-base font-medium"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!circleNameInput.trim()}
                onClick={handleSaveCurrentAsCircle}
                className="flex-1 min-h-13 px-4 rounded-full bg-brand hover:bg-card disabled:opacity-50 text-white text-base font-semibold"
              >
                Simpan Circle
              </button>
            </div>
        </Sheet>
      )}

      {/* Modal: Tambah Kontak Baru */}
      {showSavePersonModal && (
        <Sheet label="Tambah kontak" width="max-w-sm" className="px-5 pb-5 sm:p-6 space-y-4 overflow-y-auto" onClose={() => setShowSavePersonModal(false)}>
            <div>
              <h3 className="text-xl font-semibold text-ink">Tambah Kontak Baru</h3>
              <p className="text-sm text-muted mt-0.5">
                Bisa dipakai lagi di tagihan berikutnya.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-sm text-ink-soft mb-1.5">Nama Teman *</label>
                <input
                  ref={personInputRef}
                  type="text"
                  value={personNameInput}
                  onChange={(e) => setPersonNameInput(e.target.value)}
                  placeholder="Budi"
                  className="w-full min-h-12 px-4 text-base border border-line rounded-2xl focus:ring-2 focus:ring-brand outline-hidden"
                />
              </div>

              <div>
                <label className="block text-sm text-ink-soft mb-1.5">Nomor WhatsApp (Opsional)</label>
                <input
                  type="text"
                  value={personPhoneInput}
                  onChange={(e) => setPersonPhoneInput(e.target.value)}
                  placeholder="0812xxxx"
                  className="w-full min-h-12 px-4 text-base border border-line rounded-2xl focus:ring-2 focus:ring-brand outline-hidden"
                />
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSavePersonModal(false)}
                className="flex-1 min-h-13 px-4 rounded-full bg-raised hover:bg-raised-2 text-ink text-base font-medium"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!personNameInput.trim()}
                onClick={handleCreateNewPerson}
                className="flex-1 min-h-13 px-4 rounded-full bg-brand hover:bg-card disabled:opacity-50 text-white text-base font-semibold"
              >
                Simpan Kontak
              </button>
            </div>
        </Sheet>
      )}

      {/* Warning confirmation modal if removing member with items */}
      {memberToDelete && (
        <Sheet label="Hapus anggota" width="max-w-sm" className="px-5 pb-5 sm:p-6 space-y-4 overflow-y-auto" onClose={() => setMemberToDelete(null)}>
            <div className="w-10 h-10 rounded-xl bg-danger-soft text-danger flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" />
            </div>

            <div className="space-y-1">
              <h3 className="font-semibold text-ink text-xl">
                Hapus {memberToDelete.name}?
              </h3>
              <p className="text-base text-ink-soft">
                Orang ini sudah punya pesanan. Kalau dihapus, pesanannya jadi belum ada yang punya.
              </p>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMemberToDelete(null)}
                className="flex-1 min-h-13 px-4 rounded-full bg-raised hover:bg-raised-2 text-ink text-base font-medium"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => executeDeleteMember(memberToDelete.id)}
                className="flex-1 min-h-13 px-4 rounded-full bg-danger-strong hover:bg-danger text-white text-base font-semibold"
              >
                Tetap Hapus
              </button>
            </div>
        </Sheet>
      )}
    </div>
  );
};
