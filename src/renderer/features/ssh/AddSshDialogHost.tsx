import { deferred } from '../../components/deferred';
import { useSsh } from './store';

/** The "Connect to SSH Host" dialog's chunk: loads the first time it opens (rarely used). */
const addSshDialogChunk = deferred(() =>
  import('./AddSshDialog').then((module) => module.AddSshDialog),
);

/** Mount point of the "Connect to SSH Host" dialog. */
export function AddSshDialogHost(): React.JSX.Element | null {
  const open = useSsh((state) => state.dialogOpen);
  return open ? <addSshDialogChunk.Component /> : null;
}
