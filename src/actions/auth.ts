'use server';

import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  createUserSchema,
  updateUserSchema,
  changeMyPasswordSchema,
  type CreateUserInput,
  type UpdateUserInput,
  type ChangeMyPasswordInput,
} from '@/lib/validators';
import type { ActionResult, Profile } from '@/types/database';

export async function login(formData: FormData): Promise<ActionResult<{ redirectUrl: string }>> {
  const rawIdentifier = String(
    formData.get('identifier') ||
      formData.get('username') ||
      formData.get('email') ||
      ''
  );
  const password = formData.get('password') as string;

  if (!rawIdentifier || !rawIdentifier.trim()) {
    return { success: false, error: 'Username or email is required.' };
  }
  if (!password) {
    return { success: false, error: 'Password is required.' };
  }

  const cleaned = rawIdentifier.trim().toLowerCase();
  let resolvedEmail = cleaned;

  if (!cleaned.includes('@')) {
    let matchedEmail: string | null = null;
    try {
      const admin = createAdminClient();
      const { data: candidateProfiles } = await admin
        .from('profiles')
        .select('id, username')
        .ilike('username', cleaned)
        .limit(10);

      const exactMatch = (candidateProfiles || []).find(
        (p) => (p.username || '').trim().toLowerCase() === cleaned
      );

      if (exactMatch?.id) {
        const { data: userRes } = await admin.auth.admin.getUserById(exactMatch.id);
        // A known username must never fall through to a guessed address
        if (!userRes?.user?.email) {
          return { success: false, error: 'Unable to sign in. Please contact the administrator.' };
        }
        matchedEmail = userRes.user.email;
      }
    } catch (lookupErr) {
      console.error('Error resolving username to email:', lookupErr);
    }

    resolvedEmail = matchedEmail || `${cleaned}@indfurn.com`;
  }

  const supabase = await createClient();

  const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
    email: resolvedEmail,
    password,
  });

  if (authError || !authData.user) {
    return { success: false, error: 'Invalid username/email or password.' };
  }

  // Fetch user profile using createAdminClient strictly by authData.user.id
  let profile: Profile | null = null;
  let profileError: any = null;

  try {
    const admin = createAdminClient();
    const adminRes = await admin
      .from('profiles')
      .select('id, full_name, username, role, is_admin, is_active, created_at, updated_at')
      .eq('id', authData.user.id)
      .maybeSingle();

    profile = adminRes.data as Profile | null;
    profileError = adminRes.error;
  } catch (adminClientErr) {
    console.error('Error creating admin client:', adminClientErr);
    const fallbackRes = await supabase
      .from('profiles')
      .select('id, full_name, username, role, is_admin, is_active, created_at, updated_at')
      .eq('id', authData.user.id)
      .maybeSingle();

    profile = fallbackRes.data as Profile | null;
    profileError = fallbackRes.error;
  }

  if (profileError) {
    console.error('Profile fetch error:', profileError);
    await supabase.auth.signOut();
    return {
      success: false,
      error: 'Unable to retrieve user profile. Please contact the administrator.',
    };
  }

  if (!profile) {
    console.error('Profile fetch error: No profile record found for user id', authData.user.id);
    await supabase.auth.signOut();
    return {
      success: false,
      error: 'User profile not found. Please contact the administrator.',
    };
  }

  if (!profile.is_active) {
    await supabase.auth.signOut();
    return {
      success: false,
      error: 'This account has been disabled. Please contact the administrator.',
    };
  }

  // Synchronize admin-only role & admin status into auth app_metadata
  try {
    const admin = createAdminClient();
    await admin.auth.admin.updateUserById(authData.user.id, {
      app_metadata: {
        ...authData.user.app_metadata,
        role: profile.role,
        is_admin: profile.is_admin,
        is_active: profile.is_active,
      },
      user_metadata: {
        ...authData.user.user_metadata,
        full_name: profile.full_name,
      },
    });
  } catch (syncErr) {
    console.error('Failed to sync app_metadata on login:', syncErr);
  }

  let redirectUrl = '/';
  if (profile.role === 'APPROVER') {
    redirectUrl = '/approvals';
  } else if (profile.role === 'PREPARER') {
    redirectUrl = '/payments';
  } else if (profile.role === 'VERIFIER') {
    redirectUrl = '/verify';
  } else if (profile.role === 'AUDITOR') {
    redirectUrl = '/audit';
  }

  revalidatePath('/', 'layout');
  return { success: true, data: { redirectUrl } };
}

export async function logout(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath('/', 'layout');
  redirect('/login');
}

/**
 * Check case-insensitive exact username uniqueness against public.profiles
 * (verified in JS to prevent LIKE wildcard %/_ bypasses).
 */
async function ensureUniqueUsername(
  adminClient: ReturnType<typeof createAdminClient>,
  cleanUsername: string,
  excludeUserId?: string
): Promise<string | null> {
  const { data: candidates } = await adminClient
    .from('profiles')
    .select('id, username')
    .ilike('username', cleanUsername)
    .limit(10);

  const conflict = (candidates || []).find(
    (p) =>
      p.id !== excludeUserId &&
      (p.username || '').trim().toLowerCase() === cleanUsername
  );

  if (conflict) {
    return `Username "@${cleanUsername}" is already taken. Please choose another username.`;
  }
  return null;
}

/**
 * Admin action to create new team accounts (PREPARER, VERIFIER, APPROVER, AUDITOR)
 * Enforces:
 * - is_admin privilege verification
 * - role & is_admin cached in app_metadata
 * - unique username on public.profiles + optional email
 * - .upsert() on public.profiles with onConflict: 'id'
 * - atomic deleteUser rollback on failure
 * - user_company_access mapping
 */
export async function createUser(
  input: CreateUserInput
): Promise<ActionResult<Profile & { email: string }>> {
  const supabase = await createClient();

  const {
    data: { user: callerUser },
  } = await supabase.auth.getUser();

  if (!callerUser) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('role, is_admin, is_active')
    .eq('id', callerUser.id)
    .single();

  if (!callerProfile || !callerProfile.is_active || !callerProfile.is_admin) {
    return { success: false, error: 'Only an Administrator can create team user accounts.' };
  }

  const parsed = createUserSchema.safeParse(input);
  if (!parsed.success) {
    const errorMsg = parsed.error.issues[0]?.message || 'Invalid user input';
    return { success: false, error: errorMsg };
  }

  const userData = parsed.data;
  const cleanUsername = userData.username.trim().toLowerCase();
  const providedEmail = (userData.email || '').trim().toLowerCase();
  const adminClient = createAdminClient();

  const usernameConflict = await ensureUniqueUsername(adminClient, cleanUsername);
  if (usernameConflict) {
    return { success: false, error: usernameConflict };
  }

  let email = providedEmail;
  if (!email) {
    const baseLocal = cleanUsername;
    email = `${baseLocal}@indfurn.com`;
    try {
      const { data: existingAuth } = await adminClient.auth.admin.listUsers({
        page: 1,
        perPage: 1000,
      });
      const takenEmails = new Set(
        (existingAuth?.users || [])
          .map((u) => (u.email || '').trim().toLowerCase())
          .filter(Boolean)
      );
      if (takenEmails.has(email)) {
        let suffix = 2;
        while (takenEmails.has(`${baseLocal}${suffix}@indfurn.com`)) {
          suffix += 1;
        }
        email = `${baseLocal}${suffix}@indfurn.com`;
      }
    } catch {
      // Proceed with default generated email; createUser will surface collision if any
    }
  }

  // Step 1: Create auth user via Supabase Admin API (strictly lock is_admin to false)
  const { data: authRecord, error: authError } = await adminClient.auth.admin.createUser({
    email,
    password: userData.password,
    email_confirm: true,
    user_metadata: {
      full_name: userData.full_name.trim(),
      username: cleanUsername,
    },
    app_metadata: {
      role: userData.role,
      is_admin: false,
      is_active: true,
    },
  });

  if (authError || !authRecord.user) {
    return { success: false, error: authError?.message || 'Failed to create user in Auth.' };
  }

  const createdUserId = authRecord.user.id;

  // Step 2: Upsert into public.profiles (never raw .insert() to avoid race collisions)
  const { data: newProfile, error: profileError } = await adminClient
    .from('profiles')
    .upsert(
      {
        id: createdUserId,
        full_name: userData.full_name.trim(),
        username: cleanUsername,
        role: userData.role,
        is_admin: false,
        is_active: true,
      },
      { onConflict: 'id' }
    )
    .select()
    .single();

  if (profileError || !newProfile) {
    console.error('Profile upsert error:', profileError);
    // Atomic Rollback
    await adminClient.auth.admin.deleteUser(createdUserId);
    return {
      success: false,
      error: profileError?.message || 'Failed to create user profile. Action rolled back.',
    };
  }

  // Step 3: Insert company access mapping
  if (userData.company_ids && userData.company_ids.length > 0) {
    const companyAccessRows = userData.company_ids.map((companyId) => ({
      user_id: createdUserId,
      company_id: companyId,
    }));

    const { error: accessError } = await adminClient
      .from('user_company_access')
      .insert(companyAccessRows);

    if (accessError) {
      console.error('Company access insertion error:', accessError);
      // Atomic Rollback
      await adminClient.auth.admin.deleteUser(createdUserId);
      return {
        success: false,
        error: 'Failed to assign company workspaces. Action rolled back.',
      };
    }
  }

  revalidatePath('/settings');
  return { success: true, data: { ...(newProfile as Profile), email } };
}

/**
 * Admin action to update existing team accounts
 * Enforces:
 * - is_admin caller check
 * - Self-lockout guard (cannot disable self or revoke own admin status)
 * - unique username on public.profiles
 * - app_metadata sync with profiles
 * - optional auth email change and password reset
 * - user_company_access sync
 */
export async function updateUser(
  input: UpdateUserInput
): Promise<ActionResult<Profile & { email?: string }>> {
  const supabase = await createClient();

  const {
    data: { user: callerUser },
  } = await supabase.auth.getUser();

  if (!callerUser) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('id, role, is_admin, is_active')
    .eq('id', callerUser.id)
    .single();

  if (!callerProfile || !callerProfile.is_active || !callerProfile.is_admin) {
    return { success: false, error: 'Only an Administrator can edit team user accounts.' };
  }

  const parsed = updateUserSchema.safeParse(input);
  if (!parsed.success) {
    const errorMsg = parsed.error.issues[0]?.message || 'Invalid user update input';
    return { success: false, error: errorMsg };
  }

  const { user_id, full_name, username, role, is_active, company_ids } = parsed.data;
  const cleanUsername = username.trim().toLowerCase();
  const adminClient = createAdminClient();

  // Fetch target user's current profile first to preserve is_admin & protect Admin accounts
  const { data: targetProfile, error: targetFetchError } = await adminClient
    .from('profiles')
    .select('id, is_admin, is_active')
    .eq('id', user_id)
    .maybeSingle();

  if (targetFetchError || !targetProfile) {
    return { success: false, error: 'Target user record not found.' };
  }

  const usernameConflict = await ensureUniqueUsername(adminClient, cleanUsername, user_id);
  if (usernameConflict) {
    return { success: false, error: usernameConflict };
  }

  // Strictly block disabling any Administrator account (and self-lockout)
  if (targetProfile.is_admin && !is_active) {
    return { success: false, error: 'Administrator accounts cannot be disabled.' };
  }

  if (callerProfile.id === user_id && !is_active) {
    return { success: false, error: 'You cannot disable your own administrator account.' };
  }

  // Never allow promoting or demoting is_admin via this action
  const preservedIsAdmin = Boolean(targetProfile.is_admin);

  const { data: targetAuthUser, error: targetAuthError } =
    await adminClient.auth.admin.getUserById(user_id);
  if (targetAuthError || !targetAuthUser?.user) {
    return { success: false, error: 'Target sign-in account not found.' };
  }

  // 1. Change sign-in credentials first, so a rejected email or password aborts the whole edit
  const nextEmail = (parsed.data.email || '').trim().toLowerCase();
  const credentials: { email?: string; email_confirm?: boolean; password?: string } = {};
  if (nextEmail && nextEmail !== (targetAuthUser.user.email || '').toLowerCase()) {
    credentials.email = nextEmail;
    credentials.email_confirm = true;
  }
  if (parsed.data.new_password) {
    credentials.password = parsed.data.new_password;
  }

  if (Object.keys(credentials).length > 0) {
    const { error: credentialError } = await adminClient.auth.admin.updateUserById(
      user_id,
      credentials
    );
    if (credentialError) {
      return {
        success: false,
        error: `Failed to update sign-in details: ${credentialError.message}`,
      };
    }
  }

  // 2. Update public.profiles
  const { data: updatedProfile, error: profileError } = await adminClient
    .from('profiles')
    .update({
      full_name: full_name.trim(),
      username: cleanUsername,
      role,
      is_admin: preservedIsAdmin,
      is_active: Boolean(is_active),
      updated_at: new Date().toISOString(),
    })
    .eq('id', user_id)
    .select()
    .single();

  if (profileError || !updatedProfile) {
    return { success: false, error: profileError?.message || 'Failed to update user profile.' };
  }

  // 3. Sync auth.users app_metadata, ban_duration, and user_metadata
  try {
    await adminClient.auth.admin.updateUserById(user_id, {
      ban_duration: is_active ? 'none' : '876000h',
      app_metadata: {
        ...targetAuthUser.user.app_metadata,
        role,
        is_admin: preservedIsAdmin,
        is_active: Boolean(is_active),
      },
      user_metadata: {
        ...targetAuthUser.user.user_metadata,
        full_name: full_name.trim(),
        username: cleanUsername,
      },
    });
  } catch (syncErr) {
    console.error('Error updating auth app_metadata for user:', syncErr);
  }

  // 4. Update user_company_access
  if (company_ids && company_ids.length > 0) {
    // Delete existing mappings
    await adminClient.from('user_company_access').delete().eq('user_id', user_id);

    // Insert new mappings
    const companyAccessRows = company_ids.map((companyId) => ({
      user_id,
      company_id: companyId,
    }));
    await adminClient.from('user_company_access').insert(companyAccessRows);
  }

  revalidatePath('/settings');
  return {
    success: true,
    data: {
      ...(updatedProfile as Profile),
      email: credentials.email || targetAuthUser.user.email,
    },
  };
}

/**
 * Admin action to toggle team user active status (Enable / Disable)
 * Enforces self-lockout check
 */
export async function toggleUserActive(targetUserId: string): Promise<ActionResult<Profile>> {
  const supabase = await createClient();

  const {
    data: { user: callerUser },
  } = await supabase.auth.getUser();

  if (!callerUser) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  if (callerUser.id === targetUserId) {
    return { success: false, error: 'You cannot disable your own administrator account.' };
  }

  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('role, is_admin, is_active')
    .eq('id', callerUser.id)
    .single();

  if (!callerProfile || !callerProfile.is_active || !callerProfile.is_admin) {
    return { success: false, error: 'Only an Administrator can manage user access.' };
  }

  const adminClient = createAdminClient();

  const { data: currentTarget } = await adminClient
    .from('profiles')
    .select('*')
    .eq('id', targetUserId)
    .single();

  if (!currentTarget) {
    return { success: false, error: 'User record not found.' };
  }

  const newStatus = !currentTarget.is_active;

  if (currentTarget.is_admin && !newStatus) {
    return { success: false, error: 'Administrator accounts cannot be disabled.' };
  }

  const { data: updated, error } = await adminClient
    .from('profiles')
    .update({
      is_active: newStatus,
      updated_at: new Date().toISOString(),
    })
    .eq('id', targetUserId)
    .select()
    .single();

  if (error || !updated) {
    console.error('Failed to update user status in admin:', error);
    return { success: false, error: 'Failed to update user status. Please try again.' };
  }

  // Immediately revoke or restore Auth login capability + sync app_metadata.is_active
  try {
    const { data: targetAuthUser } = await adminClient.auth.admin.getUserById(targetUserId);
    await adminClient.auth.admin.updateUserById(targetUserId, {
      ban_duration: newStatus ? 'none' : '876000h',
      app_metadata: {
        ...(targetAuthUser?.user?.app_metadata || {}),
        role: currentTarget.role,
        is_admin: Boolean(currentTarget.is_admin),
        is_active: newStatus,
      },
    });
  } catch (authSyncErr) {
    console.error('Failed to sync ban_duration/app_metadata on toggleUserActive:', authSyncErr);
  }

  revalidatePath('/settings');
  return { success: true, data: updated as Profile };
}

/**
 * Self-service password change for any active logged-in user.
 * Strictly verifies the caller's current password first and updates ONLY
 * their own password in Supabase Auth without modifying username, full_name,
 * role, is_admin, or company access.
 */
export async function changeMyPassword(
  input: ChangeMyPasswordInput
): Promise<ActionResult<undefined>> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.email) {
    return { success: false, error: 'Unauthorized. Please sign in.' };
  }

  let profile: { id: string; is_active: boolean } | null = null;
  const { data: profileRow, error: profileError } = await supabase
    .from('profiles')
    .select('id, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (profileRow) {
    profile = profileRow;
  } else if (profileError && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const admin = createAdminClient();
      const { data: adminProfile } = await admin
        .from('profiles')
        .select('id, is_active')
        .eq('id', user.id)
        .maybeSingle();
      if (adminProfile) {
        profile = adminProfile;
      }
    } catch {
      // Handled below
    }
  }

  if (!profile || !profile.is_active) {
    return {
      success: false,
      error: 'Your account is not active. Please contact the administrator.',
    };
  }

  const parsed = changeMyPasswordSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid password input.',
    };
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return {
      success: false,
      error: 'Authentication service configuration is missing.',
    };
  }

  // Verify currentPassword with an ephemeral non-persisting client so the caller's live session stays intact.
  const ephemeralClient = createSupabaseClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data: verifyData, error: verifyError } =
    await ephemeralClient.auth.signInWithPassword({
      email: user.email,
      password: parsed.data.currentPassword,
    });

  if (verifyError || !verifyData.user || verifyData.user.id !== user.id) {
    return { success: false, error: 'Current password is incorrect.' };
  }

  const { error: updateError } = await supabase.auth.updateUser({
    password: parsed.data.newPassword,
  });

  if (updateError) {
    console.error('Failed to update user password:', updateError.message);
    return {
      success: false,
      error: updateError.message || 'Failed to update password. Please try again.',
    };
  }

  // Non-blocking audit log (never record password text or hashes)
  try {
    const auditClient = process.env.SUPABASE_SERVICE_ROLE_KEY
      ? createAdminClient()
      : supabase;
    await auditClient.from('audit_logs').insert({
      table_name: 'profiles',
      record_id: user.id,
      action: 'PASSWORD_CHANGED',
      changed_by: user.id,
    });
  } catch (auditErr) {
    console.warn('[Auth] Non-blocking password audit log failed:', auditErr);
  }

  return { success: true, data: undefined };
}
