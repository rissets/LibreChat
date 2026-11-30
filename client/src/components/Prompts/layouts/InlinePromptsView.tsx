import { Spinner } from '@librechat/client';
import { useParams, Navigate } from 'react-router-dom';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { useGetRole } from '~/data-provider';
import PromptForm from '../forms/PromptForm';
import { useAuthContext } from '~/hooks';

export default function InlinePromptsView() {
  const { promptId } = useParams();

  const { user, isAuthReady, isAuthenticated } = useAuthContext();
  const roleName = user?.role ?? '';
  const canLoadRole = isAuthReady && isAuthenticated && roleName !== '';
  const role = useGetRole(roleName, { enabled: canLoadRole });

  if (!isAuthReady || (canLoadRole && role.isLoading)) {
    return (
      <div className="flex w-full items-center justify-center" aria-busy="true">
        <Spinner />
      </div>
    );
  }

  if (
    !canLoadRole ||
    role.isError ||
    role.data?.permissions?.[PermissionTypes.PROMPTS]?.[Permissions.USE] !== true
  ) {
    return <Navigate to="/c/new" replace />;
  }

  return (
    <div className="bg-surface-primary-alt flex h-full w-full flex-col overflow-y-auto">
      <PromptForm promptId={promptId} />
    </div>
  );
}
