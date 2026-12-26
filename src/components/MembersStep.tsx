import React, { useEffect, useState, useRef } from 'react';
import {
  Plus,
  X,
  UserCheck,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Bookmark,
  Users,
  UserPlus,
  Star,
  Trash2,
  Check,
  FolderPlus,
  Crown,
} from 'lucide-react';
import { BillSession, Member, SavedCircle, SavedPerson } from '../types';
import { StorageService } from '../services/storage';
import { PerfProfiler } from '../utils/perfInstrumentation';
import { useSafeAutoFocus } from '../utils/safeAutoFocus';
import { MAX_MEMBERS_PER_SESSION } from '../utils/billLimits';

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

  // Active sub-tab: 'current' | 'circles' | 'contacts'
  const [viewTab, setViewTab] = useState<'current' | 'circles' | 'contacts'>('current');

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

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddMember();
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
    if (circle.members.length > MAX_MEMBERS_PER_SESSION) return;
    const newMembers: Member[] = circle.members.map((cm, idx) => ({
      id: `mem_${Date.now()}_${idx}`,
      name: cm.name,
      color: cm.color || MEMBER_COLORS[idx % MEMBER_COLORS.length],
    }));

    setMembers(newMembers);
    onUpdateMembers(newMembers);
    setViewTab('current');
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

  return (
    <div className="max-w-xl mx-auto px-4 py-6 sm:py-8 space-y-6">
      {/* Header */}
      <div>
        <div className="text-[10px] uppercase font-bold tracking-wider text-indigo-600 mb-1">
          Langkah 2 • Anggota Patungan
        </div>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          Siapa saja yang ikut patungan?
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Tambah nama teman, pilih dari kontak tersimpan, atau muat Circle pertemanan Anda.
        </p>
      </div>

      {/* Tabs: Anggota Aktif | Circle Tersimpan | Kontak Tersimpan */}
      <div className="flex bg-slate-100 p-1 rounded-xl gap-1 text-xs font-semibold">
        <button
          type="button"
          onClick={() => setViewTab('current')}
          className={`flex-1 py-2 px-3 rounded-lg transition-all flex items-center justify-center gap-1.5 ${
            viewTab === 'current'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>Sesi Ini ({members.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setViewTab('circles')}
          className={`flex-1 py-2 px-3 rounded-lg transition-all flex items-center justify-center gap-1.5 ${
            viewTab === 'circles'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Bookmark className="w-3.5 h-3.5 text-indigo-600" />
          <span>Circle ({savedCircles.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setViewTab('contacts')}
          className={`flex-1 py-2 px-3 rounded-lg transition-all flex items-center justify-center gap-1.5 ${
            viewTab === 'contacts'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Star className="w-3.5 h-3.5 text-amber-500" />
          <span>Kontak ({savedPersons.length})</span>
        </button>
      </div>

      {/* TAB 1: Sesi Ini */}
      {viewTab === 'current' && (
        <div className="space-y-4">
          {/* Input box */}
          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3">
            <div className="flex gap-2">
              <input
                ref={memberInputRef}
                id="add-member-input"
                type="text"
                value={newMemberName}
                onChange={(e) => setNewMemberName(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ketik nama teman (contoh: Adnan, Budi)..."
                className="flex-1 px-4 py-2.5 bg-white border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-sm font-medium"
              />
              <button
                id="add-member-btn"
                type="button"
                onClick={() => handleAddMember()}
                disabled={!newMemberName.trim() || isFull}
                className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50 text-white font-medium text-sm rounded-xl shadow-xs transition-all flex items-center gap-1.5 shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>Tambah</span>
              </button>
            </div>

            {isFull && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                Maksimal {MAX_MEMBERS_PER_SESSION} orang per tagihan.
                {members.length > MAX_MEMBERS_PER_SESSION &&
                  ` Orang ke-${MAX_MEMBERS_PER_SESSION + 1} dan seterusnya hanya tersimpan di perangkat ini.`}
              </p>
            )}

            {/* Quick saved persons click-to-add */}
            {savedPersons.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] font-semibold text-slate-400 flex items-center gap-1">
                  <Star className="w-3 h-3 text-amber-500" />
                  <span>Kontak Tersimpan:</span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {savedPersons.map((person) => {
                    const isAlreadyIn = members.some(
                      (m) => m.name.toLowerCase() === person.name.toLowerCase()
                    );
                    return (
                      <button
                        type="button"
                        key={person.id}
                        disabled={isAlreadyIn || isFull}
                        onClick={() => handleAddMember(person.name, person.color)}
                        className={`disabled:cursor-not-allowed px-2.5 py-1 rounded-lg text-xs font-medium transition-all flex items-center gap-1 ${
                          isAlreadyIn
                            ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-default'
                            : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200'
                        }`}
                      >
                        {isAlreadyIn ? <Check className="w-3 h-3" /> : '+'}
                        <span>{person.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Members list */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500">
              <span>DAFTAR ANGGOTA ({members.length})</span>
              {members.length > 1 && (
                <button
                  type="button"
                  onClick={() => setShowSaveCircleModal(true)}
                  className="normal-case text-indigo-600 hover:text-indigo-700 font-semibold flex items-center gap-1"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>Simpan Jadi Circle</span>
                </button>
              )}
            </div>

            {/* Payer Selector */}
            {members.length > 0 && (
              <div className="bg-amber-50/80 border border-amber-200/90 rounded-2xl p-3 sm:p-3.5 space-y-2">
                <div className="flex items-center gap-2">
                  <Crown className="w-4 h-4 text-amber-600 fill-amber-500" />
                  <span className="text-xs font-bold text-amber-900">
                    Payer (Yang Bayar Struk)
                  </span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                  {members.map((m) => {
                    const isSelected = payerMemberId === m.id;
                    return (
                      <button
                        type="button"
                        key={m.id}
                        onClick={() => handleTogglePayer(m.id)}
                        className={`px-3 py-1 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
                          isSelected
                            ? 'bg-amber-500 text-white shadow-xs ring-2 ring-amber-400/40'
                            : 'bg-white hover:bg-amber-100/60 text-slate-700 border border-amber-200'
                        }`}
                      >
                        <Crown className={`w-3 h-3 ${isSelected ? 'fill-white text-white' : 'text-amber-500'}`} />
                        <span>{m.name}</span>
                        {isSelected && (
                          <span className="text-[9px] font-extrabold uppercase bg-amber-600/90 text-amber-50 px-1 py-0.5 rounded">
                            Payer
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {members.length === 0 ? (
              <div className="p-8 text-center border border-dashed border-slate-200 rounded-2xl bg-white text-slate-400 text-sm">
                Belum ada anggota. Ketik nama di atas atau pilih dari Kontak/Circle.
              </div>
            ) : (
              <div className="space-y-2">
                {members.map((member, index) => {
                  const allocatedItems = checkMemberHasAllocations(member.id);
                  const isSavedPerson = savedPersons.some(
                    (p) => p.name.toLowerCase() === member.name.toLowerCase()
                  );
                  const isPayer = payerMemberId === member.id;

                  return (
                    <div
                      key={member.id}
                      className={`bg-white border rounded-xl p-3 flex items-center justify-between gap-3 shadow-xs transition-colors ${
                        isPayer ? 'border-amber-300 ring-1 ring-amber-200 bg-amber-50/20' : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 flex-1 min-w-0">
                        {/* Avatar circle */}
                        <div
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-white text-xs font-bold shrink-0 shadow-xs relative"
                          style={{ backgroundColor: member.color }}
                        >
                          {member.name.charAt(0).toUpperCase()}
                          {isPayer && (
                            <span className="absolute -top-1.5 -right-1.5 bg-amber-500 text-white p-0.5 rounded-full shadow-2xs">
                              <Crown className="w-2.5 h-2.5 fill-white text-white" />
                            </span>
                          )}
                        </div>

                        {/* Name edit */}
                        <input
                          type="text"
                          value={member.name}
                          onChange={(e) => handleUpdateName(member.id, e.target.value)}
                          className="text-sm font-semibold text-slate-900 bg-transparent border-none focus:outline-hidden focus:ring-1 focus:ring-indigo-500 rounded px-1 py-0.5 w-full"
                        />

                        {isPayer && (
                          <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 border border-amber-300 shrink-0 flex items-center gap-1">
                            <Crown className="w-2.5 h-2.5 fill-amber-500 text-amber-600" />
                            Payer
                          </span>
                        )}

                        {allocatedItems > 0 && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-100 shrink-0">
                            {allocatedItems} menu
                          </span>
                        )}
                      </div>

                      {/* Actions */}
                      <div className="flex items-center gap-1 shrink-0">
                        {/* Crown toggle for Payer */}
                        <button
                          type="button"
                          onClick={() => handleTogglePayer(member.id)}
                          className={`px-2 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1 ${
                            isPayer
                              ? 'bg-amber-100 text-amber-900 border border-amber-300 shadow-2xs'
                              : 'text-slate-400 hover:text-amber-600 hover:bg-amber-50'
                          }`}
                          title={isPayer ? 'Payer aktif (Otomatis Lunas)' : 'Tandai sebagai Payer (Yang nalangi struk)'}
                        >
                          <Crown className={`w-3.5 h-3.5 ${isPayer ? 'fill-amber-500 text-amber-600' : ''}`} />
                          <span className="hidden sm:inline text-[11px]">{isPayer ? 'Payer' : 'Set Payer'}</span>
                        </button>

                        {/* Star to save to contacts */}
                        <button
                          type="button"
                          onClick={() => handleSaveMemberAsPerson(member)}
                          className={`p-1.5 rounded-lg transition-colors ${
                            isSavedPerson
                              ? 'text-amber-500 hover:text-amber-600'
                              : 'text-slate-300 hover:text-amber-500'
                          }`}
                          title={isSavedPerson ? 'Tersimpan di Kontak' : 'Simpan ke Kontak'}
                        >
                          <Star className="w-3.5 h-3.5 fill-current" />
                        </button>

                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={() => handleMove(index, 'up')}
                          className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-20 transition-colors"
                          title="Geser ke atas"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={index === members.length - 1}
                          onClick={() => handleMove(index, 'down')}
                          className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-20 transition-colors"
                          title="Geser ke bawah"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => requestDeleteMember(member)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors ml-1"
                          title="Hapus anggota"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Circle Tersimpan */}
      {viewTab === 'circles' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Circle Pertemanan</h3>
              <p className="text-xs text-slate-500">
                Grup teman yang sering patungan bareng (misal: Teman Kantor, Anak Kos).
              </p>
            </div>
            {members.length > 0 && (
              <button
                type="button"
                onClick={() => setShowSaveCircleModal(true)}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Simpan Circle Baru</span>
              </button>
            )}
          </div>

          {savedCircles.length === 0 ? (
            <div className="p-8 text-center border border-dashed border-slate-200 rounded-2xl bg-white space-y-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
                <Bookmark className="w-5 h-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-800">Belum Ada Circle Tersimpan</p>
                <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                  Tambahkan anggota di tab "Sesi Ini", lalu klik "Simpan Jadi Circle" agar langsung tersimpan permanen.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {savedCircles.map((circle) => (
                <div
                  key={circle.id}
                  className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-3 shadow-xs hover:border-slate-300"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 text-sm">{circle.name}</span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100">
                        {circle.members.length} Orang
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 truncate">
                      {circle.members.map((m) => m.name).join(', ')}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleApplyCircle(circle)}
                      disabled={circle.members.length > MAX_MEMBERS_PER_SESSION}
                      className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg text-xs font-semibold shadow-xs"
                    >
                      {circle.members.length > MAX_MEMBERS_PER_SESSION
                        ? `Maksimal ${MAX_MEMBERS_PER_SESSION} orang`
                        : 'Gunakan Circle Ini'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCircle(circle.id)}
                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                      title="Hapus Circle"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Kontak Tersimpan */}
      {viewTab === 'contacts' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Kontak Tersimpan</h3>
              <p className="text-xs text-slate-500">
                Daftar teman yang sering ikut patungan, tersimpan di cloud & lokal.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowSavePersonModal(true)}
              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Tambah Kontak</span>
            </button>
          </div>

          {savedPersons.length === 0 ? (
            <div className="p-8 text-center border border-dashed border-slate-200 rounded-2xl bg-white space-y-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                <Star className="w-5 h-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-800">Belum Ada Kontak Tersimpan</p>
                <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                  Klik ikon bintang pada anggota atau tekan tombol "+ Tambah Kontak" untuk menyimpan teman.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {savedPersons.map((person) => {
                const isAlreadyIn = members.some(
                  (m) => m.name.toLowerCase() === person.name.toLowerCase()
                );

                return (
                  <div
                    key={person.id}
                    className="bg-white border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-3 shadow-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center text-white text-xs font-bold shrink-0"
                        style={{ backgroundColor: person.color || '#4F46E5' }}
                      >
                        {person.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">{person.name}</div>
                        {person.phoneNumber && (
                          <div className="text-[11px] text-slate-500">{person.phoneNumber}</div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isAlreadyIn}
                        onClick={() => {
                          handleAddMember(person.name, person.color);
                          setViewTab('current');
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                          isAlreadyIn
                            ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-default'
                            : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200'
                        }`}
                      >
                        {isAlreadyIn ? 'Sudah Ada' : '+ Masukkan'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePerson(person.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                        title="Hapus kontak"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Modal: Simpan Circle Baru */}
      {showSaveCircleModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-xl border border-slate-200 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">Simpan Sebagai Circle</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Simpan {members.length} anggota saat ini sebagai satu grup circle permanen.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Circle</label>
              <input
                ref={circleInputRef}
                type="text"
                value={circleNameInput}
                onChange={(e) => setCircleNameInput(e.target.value)}
                placeholder="Contoh: Teman Kantor / Anak Kos / Futsal"
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-hidden"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSaveCircleModal(false)}
                className="flex-1 py-2 px-3 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!circleNameInput.trim()}
                onClick={handleSaveCurrentAsCircle}
                className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold shadow-xs"
              >
                Simpan Circle
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Tambah Kontak Baru */}
      {showSavePersonModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-xl border border-slate-200 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">Tambah Kontak Baru</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Simpan data kontak teman untuk digunakan di setiap split bill.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Teman *</label>
                <input
                  ref={personInputRef}
                  type="text"
                  value={personNameInput}
                  onChange={(e) => setPersonNameInput(e.target.value)}
                  placeholder="Contoh: Budi"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nomor WhatsApp (Opsional)</label>
                <input
                  type="text"
                  value={personPhoneInput}
                  onChange={(e) => setPersonPhoneInput(e.target.value)}
                  placeholder="0812xxxx"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-hidden"
                />
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSavePersonModal(false)}
                className="flex-1 py-2 px-3 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!personNameInput.trim()}
                onClick={handleCreateNewPerson}
                className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold shadow-xs"
              >
                Simpan Kontak
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Warning confirmation modal if removing member with items */}
      {memberToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl border border-slate-200">
            <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" />
            </div>

            <div className="space-y-1">
              <h3 className="font-bold text-slate-900 text-base">
                Hapus {memberToDelete.name}?
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Anggota ini sudah memiliki item menu yang dialokasikan di struk. Jika dihapus, alokasi menu terkait akan dilepas.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setMemberToDelete(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => executeDeleteMember(memberToDelete.id)}
                className="px-4 py-2 text-xs font-medium bg-rose-600 hover:bg-rose-700 text-white rounded-xl transition-colors"
              >
                Tetap Hapus
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom bar */}
      <div className="pt-4 flex items-center justify-between gap-3 border-t border-slate-200">
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors flex items-center gap-1.5"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali</span>
        </button>

        <button
          id="members-continue-btn"
          type="button"
          disabled={members.length === 0}
          onClick={onContinue}
          className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 active:bg-indigo-800 text-white font-medium text-sm rounded-xl shadow-xs transition-all flex items-center gap-2"
        >
          <span>Lanjut ke Struk</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
