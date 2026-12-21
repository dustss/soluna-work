// Keep the provider's field names, arrays and nested custom attributes in the
// existing encrypted WeCom vault. Only the current roster has profile records.
export function setupProfiles(s){
  s.db.exec(`CREATE TABLE IF NOT EXISTS wx_member_profiles(
      person INTEGER PRIMARY KEY REFERENCES wx_directory(person), data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS wx_department_profiles(
      department INTEGER PRIMARY KEY REFERENCES wx_departments(id) ON DELETE CASCADE, data BLOB NOT NULL);
    CREATE VIEW IF NOT EXISTS wx_current_members AS
      SELECT d.*,b.realm FROM wx_directory d JOIN people p ON p.id=d.person
      JOIN wx_binding b ON b.person=p.id JOIN wx_cutover c ON c.realm=b.realm AND c.phase='live'
      WHERE d.status IN (1,2,4) AND (p.active=1 OR EXISTS(SELECT 1 FROM wx_member_profiles m WHERE m.person=d.person));`);
}
export function profiles(s,crypt,realm){
  const key=(kind,id)=>JSON.stringify(['directory',realm,kind,id]);
  const open=(kind,id,data)=>JSON.parse(crypt.open(key(kind,id),data));
  function member(id,value){
    s.run(`INSERT INTO wx_member_profiles VALUES(?,?) ON CONFLICT(person) DO UPDATE SET data=excluded.data`,
      id,crypt.seal(key('member',id),JSON.stringify(value)));
  }
  function department(id,value){
    s.run('INSERT INTO wx_department_profiles VALUES(?,?)',id,crypt.seal(key('department',id),JSON.stringify(value)));
  }
  function view(me){
    const rows=s.all(`SELECT d.person id,d.status,d.departments,p.data FROM wx_current_members d
      LEFT JOIN wx_member_profiles p ON p.person=d.person WHERE d.realm=? ORDER BY d.person`,realm);
    const byUid=new Map();
    for(const row of rows){
      row.record=row.data?open('member',row.id,row.data):{department:JSON.parse(row.departments)};
      if(row.record.userid)byUid.set(row.record.userid,row.id);
    }
    // Resolve organization links to platform IDs. Never send provider identifiers,
    // QR codes, arbitrary custom attributes, or another person's contacts to clients.
    const people=list=>(list||[]).map(uid=>byUid.get(uid)).filter(Boolean);
    const departments=s.all(`SELECT d.id,d.parent,d.name,p.data FROM wx_departments d
      LEFT JOIN wx_department_profiles p ON p.department=d.id`).map(({id,parent,name,data})=>{
      const d=data?open('department',id,data):{};
      return {id,parentid:parent,name,name_en:d.name_en,order:d.order??0,department_leader:people(d.department_leader)};
    }).sort((a,b)=>b.order-a.order||a.id-b.id);
    const directory=rows.map(({id,status,record:r})=>({
      id,status,department:r.department,main_department:r.main_department,
      order:r.order,is_leader_in_dept:r.is_leader_in_dept,direct_leader:people(r.direct_leader),
      position:r.position,alias:r.alias,english_name:r.english_name
    }));
    const mine=rows.find(row=>row.id===me.id)?.record;
    const myContact={};
    for(const field of ['mobile','telephone','email','biz_mail','address','external_position']){
      if(mine?.[field])myContact[field]=mine[field];
    }
    return {departments,directory,myContact};
  }
  function userId(id){
    const row=s.get('SELECT data FROM wx_member_profiles WHERE person=?',id);
    return row&&open('member',id,row.data).userid;
  }
  return {member,department,view,userId};
}
