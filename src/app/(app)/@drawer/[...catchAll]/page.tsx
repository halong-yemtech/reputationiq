/**
 * Any page that is not a record opened in the drawer: render nothing, which
 * closes the drawer on client navigation (an unmatched slot would otherwise
 * keep showing its last content).
 */
export default function DrawerClosed() {
  return null;
}
